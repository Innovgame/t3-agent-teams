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
    /// Show run IDs for one original thread and worktree.
    List {
        #[arg(long)]
        thread: String,
    },
    /// Start a new run without overwriting an existing one.
    Init(Identity),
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
fn main() -> Result<()> {
    let cli = Cli::parse();
    let repo = Repo::open(&cli.repo)?;
    let home = || std::env::home_dir().context("home directory unavailable");
    let store = |id: Identity| Store::open(&repo, &home()?, id.thread, id.run);
    let json = match cli.command {
        Action::Snapshot => serde_json::to_string_pretty(&repo.snapshot()?)?,
        Action::List { thread } => {
            serde_json::to_string_pretty(&Store::list(&repo, &home()?, &thread)?)?
        }
        Action::Init(id) => serde_json::to_string_pretty(&store(id)?.init()?)?,
        Action::Checkpoint { id, revision, spec } => {
            ensure!(!io::stdin().is_terminal(), "pipe a JSON update on stdin");
            let update = serde_json::from_reader(io::stdin().lock())?;
            serde_json::to_string_pretty(&store(id)?.checkpoint(revision, &spec, update)?)?
        }
        Action::Resume { id, spec } => {
            let state = store(id)?.load()?;
            serde_json::to_string_pretty(&state.resume(&spec, repo.snapshot()?)?)?
        }
    };
    println!("{json}");
    Ok(())
}
