use agent_teams_core::{Category, Knowledge, Metrics, Repo, Store};
use anyhow::{Context, Result, ensure};
use clap::{Args, Parser, Subcommand};
use std::{
    io::{self, IsTerminal},
    path::PathBuf,
};

#[derive(Parser)]
#[command(
    version,
    about = "Record and recover Agent Teams work across host sessions"
)]
struct Cli {
    #[arg(long, default_value = ".", global = true)]
    repo: PathBuf,
    #[command(subcommand)]
    command: Action,
}

#[derive(Args)]
struct Identity {
    /// Original thread ID, even after a handoff.
    #[arg(long)]
    thread: String,
    /// Stable run identifier within the original thread.
    #[arg(long)]
    run: String,
}

#[derive(Subcommand)]
enum Action {
    /// Preview role-specific skills, MCPs and checks. Does not run tools.
    Guide {
        #[arg(long)]
        role: String,
        #[arg(long)]
        category: Category,
    },
    /// Manage explicitly recorded project knowledge.
    Knowledge {
        #[command(subcommand)]
        action: KnowledgeAction,
    },
    /// Summarize historical runs of this worktree.
    Metrics {
        #[arg(long)]
        thread: Option<String>,
        #[arg(long)]
        baseline: Option<PathBuf>,
    },
    /// Print the current Git and worktree fingerprint.
    Snapshot {
        /// Include per-path fingerprints for a later review. Save outside the repository.
        #[arg(long, conflicts_with = "since_review")]
        review: bool,
        /// Compare to the saved review snapshot from this worktree.
        #[arg(long, requires = "reviewed_id")]
        since_review: Option<PathBuf>,
        /// Snapshot ID from the previous independent review receipt.
        #[arg(long, requires = "since_review")]
        reviewed_id: Option<String>,
    },
    /// Show user-wide concurrency limits, active slots and cooldown deadlines.
    Runtime,
    /// Show run IDs for one original thread and worktree.
    List {
        #[arg(long)]
        thread: String,
    },
    /// Start a new run without overwriting an existing one.
    Init {
        #[command(flatten)]
        id: Identity,
        /// Freeze the delivery contract from JSON on stdin.
        #[arg(long)]
        contract: bool,
        /// Reserve provider, model and resource capacity on dispatch.
        #[arg(long)]
        runtime: bool,
    },
    /// Execute one explicitly supplied, predeclared gate at the Git root.
    Verify {
        #[command(flatten)]
        id: Identity,
        #[arg(long)]
        spec: String,
        #[arg(long)]
        revision: u64,
        #[arg(long)]
        gate: String,
        /// Share the heavy build limit with runtime dispatches.
        #[arg(long)]
        heavy: bool,
        #[arg(long,default_value="900",value_parser=clap::value_parser!(u64).range(1..=86400))]
        timeout: u64,
        #[arg(last=true,required=true,num_args=1..)]
        argv: Vec<String>,
    },
    /// Check the latest delivery evidence. Exit 2 if blocked.
    Check {
        #[command(flatten)]
        id: Identity,
        #[arg(long)]
        spec: String,
        /// Reference to explicit user consent for same-family review.
        #[arg(long)]
        same_family_approval: Option<String>,
    },
    /// Apply a JSON update from stdin under a revision check.
    Checkpoint {
        #[command(flatten)]
        id: Identity,
        #[arg(long)]
        revision: u64,
        /// Current acceptance criteria digest or version.
        #[arg(long)]
        spec: String,
    },
    /// Compare saved work against current inputs without dispatching tasks.
    Resume {
        #[command(flatten)]
        id: Identity,
        #[arg(long)]
        spec: String,
        /// Show latest task actions and outstanding checks without history or reports.
        #[arg(long)]
        brief: bool,
    },
}

#[derive(Subcommand)]
enum KnowledgeAction {
    /// Insert or replace a JSON entry read from stdin.
    Put {
        #[arg(long)]
        revision: u64,
    },
    /// Return matching current entries and stale IDs.
    Recall {
        #[arg(long)]
        role: String,
        #[arg(long)]
        category: Option<Category>,
        /// Match a literal, case-sensitive knowledge ID prefix.
        #[arg(long)]
        id_prefix: Option<String>,
        /// Match any listed repo-relative source exactly. Repeat for more paths.
        #[arg(long)]
        source: Vec<String>,
    },
    Remove {
        #[arg(long)]
        revision: u64,
        #[arg(long)]
        id: String,
    },
}

fn with_guidance(value: &impl serde::Serialize, run: &agent_teams_core::Run) -> Result<String> {
    let mut json = serde_json::to_value(value)?;
    let guidance = run.guidance()?;
    if !guidance.is_empty() {
        json["guidance"] = serde_json::to_value(guidance)?;
    }
    Ok(serde_json::to_string_pretty(&json)?)
}
fn main() -> Result<std::process::ExitCode> {
    let cli = Cli::parse();
    let repo = Repo::open(&cli.repo)?;
    let home = || std::env::home_dir().context("home directory unavailable");
    let store = |id: Identity| Store::open(&repo, &home()?, id.thread, id.run);
    let mut passed = true;
    let json = match cli.command {
        Action::Guide { category, role } => serde_json::to_string_pretty(&category.guide(&role)?)?,
        Action::Metrics { thread, baseline } => {
            let mut report = Metrics::collect(&repo, &home()?, thread.as_deref())?;
            if let Some(path) = baseline {
                let baseline = std::fs::read_to_string(path)?;
                report.compare(&serde_json::from_str(
                    baseline.trim_start_matches('\u{feff}'),
                )?)?;
            }
            serde_json::to_string_pretty(&report)?
        }
        Action::Knowledge { action } => {
            let book = Knowledge::open(&repo, &home()?)?;
            match action {
                KnowledgeAction::Put { revision } => {
                    ensure!(!io::stdin().is_terminal(), "pipe a JSON entry on stdin");
                    let entry = serde_json::from_reader(io::stdin().lock())?;
                    serde_json::json!({"revision":book.put(revision,entry)?}).to_string()
                }
                KnowledgeAction::Remove { revision, id } => {
                    serde_json::json!({"revision":book.remove(revision,&id)?}).to_string()
                }
                KnowledgeAction::Recall {
                    role,
                    category,
                    id_prefix,
                    source,
                } => serde_json::to_string_pretty(&book.recall_filtered(
                    &role,
                    category,
                    id_prefix.as_deref(),
                    &source,
                )?)?,
            }
        }
        Action::Snapshot {
            review,
            since_review,
            reviewed_id,
        } => {
            if let Some(path) = since_review {
                let data = std::fs::read_to_string(path)?;
                let before = serde_json::from_str(data.trim_start_matches('\u{feff}'))?;
                let diff = repo.review_changes(
                    before,
                    reviewed_id.as_deref().context("missing reviewed id")?,
                )?;
                serde_json::to_string_pretty(&diff)?
            } else if review {
                serde_json::to_string_pretty(&repo.review_snapshot()?)?
            } else {
                serde_json::to_string_pretty(&repo.snapshot()?)?
            }
        }
        Action::List { thread } => {
            serde_json::to_string_pretty(&Store::list(&repo, &home()?, &thread)?)?
        }
        Action::Runtime => serde_json::to_string_pretty(&Store::runtime(&repo, &home()?)?)?,
        Action::Init {
            id,
            contract,
            runtime,
        } => {
            let c = if contract {
                ensure!(!io::stdin().is_terminal(), "pipe the contract on stdin");
                Some(serde_json::from_reader(io::stdin().lock())?)
            } else {
                None
            };
            serde_json::to_string_pretty(&store(id)?.start_with_runtime(c, runtime)?.compact())?
        }
        Action::Verify {
            id,
            spec,
            revision,
            gate,
            heavy,
            timeout,
            argv,
        } => {
            let v = store(id)?.verify(
                revision,
                &spec,
                gate,
                argv,
                std::time::Duration::from_secs(timeout),
                heavy,
            )?;
            passed = v.passed();
            serde_json::to_string_pretty(&v)?
        }
        Action::Check {
            id,
            spec,
            same_family_approval,
        } => {
            let v = store(id)?.check(&spec, same_family_approval)?;
            passed = v.accepted;
            serde_json::to_string_pretty(&v)?
        }
        Action::Checkpoint { id, revision, spec } => {
            ensure!(!io::stdin().is_terminal(), "pipe a JSON update on stdin");
            let update = serde_json::from_reader(io::stdin().lock())?;
            let run = store(id)?.checkpoint(revision, &spec, update)?.compact();
            with_guidance(&run, &run)?
        }
        Action::Resume { id, spec, brief } => {
            let state = store(id)?.load()?.compact();
            let current = repo.snapshot()?;
            if brief {
                serde_json::to_string_pretty(&state.resume_brief(&spec, current)?)?
            } else {
                with_guidance(&state.resume(&spec, current)?, &state)?
            }
        }
    };
    println!("{json}");
    Ok(std::process::ExitCode::from(if passed { 0 } else { 2 }))
}
