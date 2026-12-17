use super::{Attempt, Run, Status, check_text};
use crate::{
    Repo,
    store::{read_state, state_dir},
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

#[derive(Default, Serialize, Deserialize, PartialEq)]
struct Counts {
    attempts: u64,
    completed: u64,
    failed: u64,
    blocked: u64,
    pending: u64,
    retries: u64,
    fallbacks: u64,
}
impl Counts {
    fn check(&self) -> Result<()> {
        let statuses = [self.pending, self.failed, self.blocked, self.completed];
        ensure!(
            statuses.into_iter().map(u128::from).sum::<u128>() == u128::from(self.attempts)
                && self.retries <= self.attempts
                && self.fallbacks <= self.attempts,
            "inconsistent metrics counters"
        );
        Ok(())
    }

    fn verify_groups<'a>(&self, groups: impl Iterator<Item = &'a Counts>) -> Result<()> {
        let mut sum = Self::default();
        for group in groups {
            group.check()?;
            sum.attempts = sum
                .attempts
                .checked_add(group.attempts)
                .ok_or_else(|| anyhow::anyhow!("invalid group count"))?;
            sum.completed += group.completed;
            sum.failed += group.failed;
            sum.blocked += group.blocked;
            sum.pending += group.pending;
            sum.retries += group.retries;
            sum.fallbacks += group.fallbacks;
        }
        ensure!(sum == *self, "metrics breakdown differs from total");
        Ok(())
    }
    fn record(&mut self, a: &Attempt, retry: bool) {
        self.attempts += 1;
        match a.status {
            Status::Completed => self.completed += 1,
            Status::Failed => self.failed += 1,
            Status::Blocked => self.blocked += 1,
            _ => self.pending += 1,
        }
        self.retries += u64::from(retry);
        self.fallbacks += u64::from(a.allocation.as_ref().is_some_and(|a| a.fallback));
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Gates {
    passed: u64,
    failed: u64,
    unfinished: u64,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Metrics {
    version: u32,
    scope: String,
    runs: u64,
    skipped: u64,
    total: Counts,
    gates: Gates,
    categories: BTreeMap<String, Counts>,
    models: BTreeMap<String, BTreeMap<String, Counts>>,
    failures: BTreeMap<String, u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    delta: Option<BTreeMap<String, i128>>,
}

impl Metrics {
    pub fn collect(repo: &Repo, home: &Path, thread: Option<&str>) -> Result<Self> {
        if let Some(id) = thread {
            check_text(id)?;
        }
        let dir = state_dir(repo, home)?;
        let key = repo.key();
        let instance = repo.instance()?;
        let scope = blake3::hash(&serde_json::to_vec(&(&instance, thread))?)
            .to_hex()
            .to_string();
        let mut metrics = Self {
            version: 1,
            scope,
            ..Self::default()
        };
        if !dir.try_exists()? {
            return Ok(metrics);
        }
        let mut seen = BTreeSet::new();
        let mut paths = Vec::new();
        for file in fs::read_dir(dir)? {
            let file = file?;
            if file.path().extension().is_some_and(|ext| ext == "json")
                && file.file_type()?.is_file()
            {
                paths.push(file.path());
            }
        }
        // Match Store::open: a managed record takes precedence over its legacy sibling.
        paths.sort_by_key(|p| !p.to_string_lossy().ends_with(".runtime.json"));
        for path in paths {
            let Ok(run) = read_state(&path) else {
                if thread.is_none() {
                    metrics.skipped += 1;
                }
                continue;
            };
            if thread.is_some_and(|id| id != run.scope.thread) {
                continue;
            }
            let hash = blake3::hash(&serde_json::to_vec(&run.scope)?).to_hex();
            let base = path.parent().unwrap().join(hash.as_str());
            let marker = base.with_extension("instance");
            // Lock files can be recreated. Only an explicit instance marker
            // binds history to this checkout, regardless of its timestamps.
            let belongs = marker.symlink_metadata().is_ok_and(|m| m.is_file())
                && fs::read(&marker)
                    .ok()
                    .and_then(|data| serde_json::from_slice::<String>(&data).ok())
                    .as_ref()
                    == Some(&instance);
            let suffix = if run.version == 3 {
                "runtime.json"
            } else {
                "json"
            };
            if !belongs
                || run.scope.worktree != key
                || path.file_name().unwrap() != format!("{hash}.{suffix}").as_str()
                || !seen.insert((run.scope.thread.clone(), run.scope.run.clone()))
            {
                metrics.skipped += 1;
                continue;
            }
            metrics.add(&run)?;
        }
        Ok(metrics)
    }

    fn add(&mut self, run: &Run) -> Result<()> {
        self.runs += 1;
        for history in run.tasks.values() {
            let mut retry = false;
            for a in history {
                let mut category = "unknown".to_string();
                let mut target = ("unknown", "unknown");
                if let Some(alloc) = &a.allocation {
                    target = (&alloc.target.provider_instance_id, &alloc.target.model);
                    if let Some(c) = alloc.category {
                        category = serde_json::to_value(c)?.as_str().unwrap().into();
                    }
                    if let Some(f) = &alloc.failure {
                        let kind = serde_json::to_value(f.kind)?;
                        *self
                            .failures
                            .entry(kind.as_str().unwrap().into())
                            .or_default() += 1;
                    }
                }
                self.total.record(a, retry);
                self.categories
                    .entry(category)
                    .or_default()
                    .record(a, retry);
                self.models
                    .entry(target.0.into())
                    .or_default()
                    .entry(target.1.into())
                    .or_default()
                    .record(a, retry);
                retry = matches!(a.status, Status::Failed | Status::Blocked);
            }
        }
        if let Some(d) = &run.delivery {
            for gate in &d.verifications {
                if gate.passed() {
                    self.gates.passed += 1;
                } else if gate.after.is_none() && gate.error.is_none() && gate.exit_code.is_none() {
                    self.gates.unfinished += 1;
                } else {
                    self.gates.failed += 1;
                }
            }
        }
        Ok(())
    }

    pub fn compare(&mut self, previous: &Self) -> Result<()> {
        ensure!(
            self.scope == previous.scope && self.version == previous.version,
            "incompatible metrics scope or version"
        );
        previous.total.check()?;
        ensure!(
            previous.total.retries <= previous.total.failed + previous.total.blocked,
            "impossible retry count"
        );
        ensure!(
            previous.runs > 0
                || (previous.total.attempts == 0
                    && previous.gates.passed == 0
                    && previous.gates.failed == 0
                    && previous.gates.unfinished == 0),
            "counters without runs"
        );
        previous.total.verify_groups(previous.categories.values())?;
        previous.total.verify_groups(
            previous
                .models
                .values()
                .flat_map(|providers| providers.values()),
        )?;
        let counters = |m: &Self| {
            [
                ("runs", m.runs),
                ("skipped", m.skipped),
                ("attempts", m.total.attempts),
                ("completed", m.total.completed),
                ("failed", m.total.failed),
                ("blocked", m.total.blocked),
                ("pending", m.total.pending),
                ("retries", m.total.retries),
                ("fallbacks", m.total.fallbacks),
                ("gates_passed", m.gates.passed),
                ("gates_failed", m.gates.failed),
                ("gates_unfinished", m.gates.unfinished),
            ]
        };
        self.delta = Some(
            counters(self)
                .into_iter()
                .zip(counters(previous))
                .map(|((name, current), (_, old))| {
                    (name.to_owned(), i128::from(current) - i128::from(old))
                })
                .collect(),
        );
        Ok(())
    }
}
