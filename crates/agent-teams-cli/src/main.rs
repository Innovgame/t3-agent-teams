use agent_teams_core::{Repo, Store};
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
    /// Print the current Git and worktree fingerprint.
    Snapshot,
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
    },
}
fn main() -> Result<std::process::ExitCode> {
    let cli = Cli::parse();
    let repo = Repo::open(&cli.repo)?;
    let home = || std::env::home_dir().context("home directory unavailable");
    let store = |id: Identity| Store::open(&repo, &home()?, id.thread, id.run);
    let mut passed = true;
    let json = match cli.command {
        Action::Snapshot => serde_json::to_string_pretty(&repo.snapshot()?)?,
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
            serde_json::to_string_pretty(
                &store(id)?.checkpoint(revision, &spec, update)?.compact(),
            )?
        }
        Action::Resume { id, spec } => {
            let state = store(id)?.load()?.compact();
            serde_json::to_string_pretty(&state.resume(&spec, repo.snapshot()?)?)?
        }
    };
    println!("{json}");
    Ok(std::process::ExitCode::from(if passed { 0 } else { 2 }))
}
