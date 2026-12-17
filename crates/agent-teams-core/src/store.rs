use crate::{Repo, Run, Scope, Update, run::check_text};
use anyhow::{Context, Result, ensure};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

fn state_dir(repo: &Repo, home: &Path) -> Result<PathBuf> {
    let mut dir = fs::canonicalize(home).context("invalid home directory")?;
    for part in [".t3", "agent-teams", "runs", &repo.key()] {
        dir.push(part);
        if dir.try_exists()? {
            dir = fs::canonicalize(dir)?;
        }
        ensure!(
            !dir.starts_with(repo.root()),
            "state must be outside the worktree"
        );
    }
    Ok(dir)
}

pub struct Store<'a> {
    repo: &'a Repo,
    path: PathBuf,
    scope: Scope,
}

impl<'a> Store<'a> {
    /// Recover run IDs after losing the handoff without exposing sibling task reports.
    pub fn list(repo: &Repo, home: &Path, thread: &str) -> Result<Vec<String>> {
        check_text(thread)?;
        let dir = state_dir(repo, home)?;
        let mut ids = Vec::new();
        if dir.try_exists()? {
            for entry in fs::read_dir(dir)? {
                let entry = entry?;
                let path = entry.path();
                if path.extension().is_some_and(|ext| ext == "json") && entry.file_type()?.is_file()
                {
                    let run = read_state(&path);
                    match run {
                        Ok(run)
                            if run.scope.thread == thread && run.scope.worktree == repo.key() =>
                        {
                            ids.push(run.scope.run)
                        }
                        Ok(_) => (),
                        Err(error) => {
                            eprintln!("Skipping unreadable run {}: {error}", path.display())
                        }
                    }
                }
            }
        }
        ids.sort();
        Ok(ids)
    }

    pub fn open(repo: &'a Repo, home: &Path, thread: String, run: String) -> Result<Self> {
        check_text(&thread)?;
        check_text(&run)?;
        let scope = Scope {
            worktree: repo.key(),
            thread,
            run,
        };
        let key = blake3::hash(&serde_json::to_vec(&scope)?).to_hex();
        let dir = state_dir(repo, home)?;
        Ok(Self {
            repo,
            path: dir.join(format!("{key}.json")),
            scope,
        })
    }

    pub fn load(&self) -> Result<Run> {
        let run = read_state(&self.path)?;
        ensure!(run.scope == self.scope, "run identity mismatch");
        Ok(run)
    }

    pub fn init(self) -> Result<Run> {
        let _lock = self.lock()?;
        ensure!(!self.path.try_exists()?, "run already exists");
        let run = Run::new(self.scope, self.repo.snapshot()?);
        save(&self.path, &run)?;
        Ok(run)
    }

    pub fn checkpoint(&self, revision: u64, spec: &str, update: Update) -> Result<Run> {
        let _lock = self.lock()?;
        let mut run = self.load()?;
        ensure!(
            revision == run.revision,
            "revision conflict; resume before retrying"
        );
        let snapshot = update
            .needs_snapshot()
            .then(|| self.repo.snapshot())
            .transpose()?;
        run.apply(update, spec, snapshot.as_ref().map(|s| s.id.as_str()))?;
        save(&self.path, &run)?;
        Ok(run)
    }

    // The lock inode stays in place across atomic JSON replacements.
    fn lock(&self) -> Result<File> {
        fs::create_dir_all(self.path.parent().unwrap())?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.path.with_extension("lock"))?;
        lock.try_lock().context("run busy")?;
        Ok(lock)
    }
}

fn read_state(path: &Path) -> Result<Run> {
    let run: Run = serde_json::from_reader(File::open(path).context("cannot open run")?)
        .context("invalid run JSON")?;
    run.validate()?;
    Ok(run)
}

fn save(path: &Path, state: &Run) -> Result<()> {
    let dir = path.parent().unwrap();
    let mut file = NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(&mut file, state)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    Ok(())
}
