use crate::run::runtime::{self, Pool};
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

pub(crate) fn data_dir(repo: &Repo, home: &Path, parts: &[&str]) -> Result<PathBuf> {
    let mut dir = fs::canonicalize(home).context("invalid home directory")?;
    for part in [".t3", "agent-teams"]
        .into_iter()
        .chain(parts.iter().copied())
    {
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

pub(crate) fn state_dir(repo: &Repo, home: &Path) -> Result<PathBuf> {
    data_dir(repo, home, &["runs", &repo.key()])
}

pub struct Store<'a> {
    repo: &'a Repo,
    path: PathBuf,
    base: PathBuf,
    runs: PathBuf,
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
        let base = dir.join(key.to_string());
        let managed = base.with_extension("runtime.json");
        let path = if managed.try_exists()? {
            managed
        } else {
            base.with_extension("json")
        };
        Ok(Self {
            repo,
            path,
            base,
            runs: dir.parent().unwrap().to_path_buf(),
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
        self.start_with_runtime(contract, false)
    }

    pub fn start_with_runtime(mut self, contract: Option<Contract>, runtime: bool) -> Result<Run> {
        let _lock = self.lock()?;
        ensure!(
            !self.base.with_extension("json").try_exists()?
                && !self.base.with_extension("runtime.json").try_exists()?,
            "run already exists"
        );
        let mut files = BTreeMap::new();
        let snap = self.repo.capture(contract.as_ref().map(|_| &mut files))?;
        let mut run = Run::new(self.scope, snap);
        if let Some(c) = contract {
            run.version = 2;
            run.delivery = Some(Delivery::new(c, files)?);
        }
        if runtime {
            run.version = 3;
            self.path = self.base.with_extension("runtime.json");
        }
        // Keep v1-v3 JSON readable by old CLIs. Publish identity before the run.
        save(
            &self.base.with_extension("instance"),
            &self.repo.instance()?,
        )?;
        save(&self.path, &run)?;
        Ok(run)
    }

    pub fn check(&self, spec: &str, approval: Option<String>) -> Result<Verdict> {
        let lock = File::open(self.base.with_extension("lock"))?;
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
        heavy: bool,
    ) -> Result<Verification> {
        let _lock = self.lock()?;
        let mut run = self.load()?;
        ensure!(
            run.revision == revision,
            "revision conflict; resume before retrying"
        );
        let delivery = run.delivery.as_mut().context("missing contract")?;
        delivery.check_command(spec, &gate, &argv)?;
        let _heavy = if heavy {
            ensure!(run.version == 3, "--heavy requires a runtime run");
            let _allocation = lock_file(&self.runs.join("runtime.lock"))?;
            Pool::load(&self.runs)?.check_heavy()?;
            Some(lock_file(&self.base.with_extension("heavy.lock"))?)
        } else {
            None
        };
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
        let runtime = run.version == 3;
        let mut admission = if runtime && update.dispatches() {
            ensure!(
                !update.settles(),
                "settle before dispatch in separate checkpoints"
            );
            Some(runtime::resolve(
                self.repo.root(),
                update.astra_only,
                update.route_approval.as_deref(),
            )?)
        } else {
            None
        };
        // Check the frozen tree after the external resolver has returned.
        let snapshot = update
            .needs_snapshot()
            .then(|| self.repo.snapshot())
            .transpose()?;
        // Lock order is always run -> user. The existing run on disk contributes
        // its live reservations once. Each new dispatch extends this view in memory.
        let _shared = if runtime && (update.dispatches() || update.settles()) {
            Some(lock_file(&self.runs.join("runtime.lock"))?)
        } else {
            None
        };
        if let Some(ctx) = &mut admission {
            ctx.pool = Pool::load(&self.runs)?;
        }
        run.apply(
            update,
            spec,
            snapshot.as_ref().map(|s| s.id.as_str()),
            admission.as_mut(),
        )?;
        save(&self.path, &run)?;
        Ok(run)
    }

    pub fn runtime(repo: &Repo, home: &Path) -> Result<Pool> {
        let dir = state_dir(repo, home)?;
        Pool::load(dir.parent().unwrap())
    }

    // The lock inode stays in place across atomic JSON replacements.
    fn lock(&self) -> Result<File> {
        fs::create_dir_all(self.path.parent().unwrap())?;
        lock_file(&self.base.with_extension("lock"))
    }
}

pub(crate) fn lock_file(path: &Path) -> Result<File> {
    let lock = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    lock.try_lock().context("run or runtime busy")?;
    Ok(lock)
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

pub(crate) fn read_state(path: &Path) -> Result<Run> {
    let run: Run = serde_json::from_reader(File::open(path).context("cannot open run")?)
        .context("invalid run JSON")?;
    run.validate()?;
    Ok(run)
}

pub(crate) fn save(path: &Path, state: &impl serde::Serialize) -> Result<()> {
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
