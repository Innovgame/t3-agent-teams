use crate::{Contract, Verdict, Verification, run::delivery::Delivery};
use crate::{Repo, Run, Scope, Update, run::check_text};
use anyhow::{Context, Result, ensure};
use std::{collections::BTreeMap, time::Duration};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use wait_timeout::ChildExt;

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
        self.start(None)
    }

    pub fn start(self, contract: Option<Contract>) -> Result<Run> {
        let _lock = self.lock()?;
        ensure!(!self.path.try_exists()?, "run already exists");
        let mut files = BTreeMap::new();
        let snap = self.repo.capture(contract.as_ref().map(|_| &mut files))?;
        let mut run = Run::new(self.scope, snap);
        if let Some(c) = contract {
            run.version = 2;
            run.delivery = Some(Delivery::new(c, files)?);
        }
        save(&self.path, &run)?;
        Ok(run)
    }

    pub fn check(&self, spec: &str, approval: Option<String>) -> Result<Verdict> {
        let lock = File::open(self.path.with_extension("lock"))?;
        lock.try_lock_shared().context("run busy")?;
        let run = self.load()?;
        let mut files = BTreeMap::new();
        let snap = self.repo.capture(Some(&mut files))?;
        run.verdict(spec, snap.id, files, approval)
    }

    pub fn verify(
        &self,
        revision: u64,
        spec: &str,
        gate: String,
        argv: Vec<String>,
        timeout: Duration,
    ) -> Result<Verification> {
        let _lock = self.lock()?;
        let mut run = self.load()?;
        ensure!(
            run.revision == revision,
            "revision conflict; resume before retrying"
        );
        let delivery = run.delivery.as_mut().context("missing contract")?;
        delivery.check_command(spec, &gate, &argv)?;
        let mut attempt = Verification {
            revision: revision.checked_add(1).context("revision exhausted")?,
            gate,
            argv,
            before: self.repo.snapshot()?.id,
            after: None,
            exit_code: None,
            error: None,
        };
        // Persist an unfinished attempt before any side effect. Even a killed
        // CLI can no longer fall back to an earlier successful verification.
        run.revision = attempt.revision;
        delivery.verifications.push(attempt.clone());
        save(&self.path, &run)?;
        match execute(self.repo.root(), &attempt.argv, timeout) {
            Ok(code) => attempt.exit_code = code,
            Err(error) => attempt.error = Some(error.to_string()),
        }
        match self.repo.snapshot() {
            Ok(snapshot) => attempt.after = Some(snapshot.id),
            Err(error) => {
                attempt.error = Some(format!("post-verification snapshot failed: {error}"))
            }
        }
        run.revision = run.revision.checked_add(1).context("revision exhausted")?;
        attempt.revision = run.revision;
        *run.delivery
            .as_mut()
            .unwrap()
            .verifications
            .last_mut()
            .unwrap() = attempt.clone();
        save(&self.path, &run)?;
        Ok(attempt)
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

fn execute(root: &Path, argv: &[String], timeout: Duration) -> Result<Option<i32>> {
    let mut child = crate::snapshot::rooted_command(root, &argv[0])
        .args(&argv[1..])
        .stdout(std::io::stderr())
        .spawn()?;
    match child.wait_timeout(timeout)? {
        Some(status) => Ok(status.code()),
        None => {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("verification timed out")
        }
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
