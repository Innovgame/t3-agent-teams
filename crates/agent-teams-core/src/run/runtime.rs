use super::{Attempt, Kind, Run, Status, check_text};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use wait_timeout::ChildExt;

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    #[serde(skip_serializing)]
    category: Option<crate::Category>,
    pub(super) role: String,
    eligible: Option<Vec<Eligible>>,
    mode: Option<String>,
    #[serde(default)]
    heavy: bool,
    #[serde(default)]
    visual: bool,
    #[serde(default)]
    exclusive: Vec<String>,
    inspection: Option<String>,
    retry_approval: Option<String>,
}

impl Request {
    pub(super) fn validate_review_mode(&self, kind: Kind, formal: bool) -> Result<()> {
        if self.mode.as_deref() == Some("routine_review") {
            ensure!(
                !formal && kind == Kind::Review && self.role == "logic_reviewer",
                "routine_review requires a non-contract logic review"
            );
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Eligible {
    provider_instance_id: String,
    model: String,
}

// Optional fields in incoming dispatch requests are mandatory on disk.
fn stored_route<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Request, D::Error> {
    let data = serde_json::Value::deserialize(deserializer)?;
    for key in ["heavy", "visual", "exclusive"] {
        if data.get(key).is_none() {
            return Err(serde::de::Error::missing_field(key));
        }
    }
    serde_json::from_value(data).map_err(serde::de::Error::custom)
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Target {
    pub(super) provider_instance_id: String,
    pub(super) model: String,
    options: serde_json::Value,
}

#[derive(Deserialize)]
struct Candidate {
    #[serde(flatten)]
    target: Target,
    modes: BTreeMap<String, serde_json::Value>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Routes {
    approval_required: bool,
    roles: BTreeMap<String, serde_json::Value>,
}

// Only run the resolver shipped in this binary, never a script in the target repository.
pub(crate) fn resolve(root: &Path, astra: bool, approval: Option<&str>) -> Result<Admission> {
    let dir = tempfile::tempdir()?;
    #[cfg(windows)]
    let mut command = {
        let script = dir.path().join("resolve.ps1");
        fs::write(
            &script,
            include_bytes!("../../../../skills/agent-teams/scripts/resolve-models.ps1"),
        )?;
        let mut cmd = crate::snapshot::rooted_command(root, "powershell.exe");
        cmd.args(["-NoProfile", "-NonInteractive", "-File"])
            .arg(script)
            .args(["-RepoPath", ".", "-Json"]);
        if astra {
            cmd.arg("-AstraOnly");
        }
        cmd
    };
    #[cfg(not(windows))]
    let mut command = {
        let script = dir.path().join("resolve.sh");
        fs::write(
            &script,
            include_bytes!("../../../../skills/agent-teams/scripts/resolve-models.sh"),
        )?;
        let mut cmd = crate::snapshot::rooted_command(root, "bash");
        cmd.arg(script).args(["--repo", ".", "--json"]);
        if astra {
            cmd.arg("--astra-only");
        }
        cmd
    };
    // Preserve the caller's interpretation of the trusted path across chdir.
    if let Some(config) = std::env::var_os("T3_AGENT_TEAMS_CONFIG")
        && !config.to_string_lossy().trim().is_empty()
        && !Path::new(&config).starts_with("~")
    {
        command.env("T3_AGENT_TEAMS_CONFIG", std::path::absolute(config)?);
    }
    let file = dir.path().join("routes.json");
    let mut child = command.stdout(File::create(&file)?).spawn()?;
    let Some(status) = child.wait_timeout(Duration::from_secs(30))? else {
        let _ = child.kill();
        let _ = child.wait();
        bail!("resolver timed out")
    };
    ensure!(
        status.success(),
        "model resolution failed; check resolve-models"
    );
    let routes: Routes = serde_json::from_reader(File::open(file)?)?;
    if routes.approval_required {
        check_text(approval.context("route_approval required")?)?;
    }
    Ok(Admission {
        routes,
        pool: Pool::default(),
    })
}

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(super) enum Reason {
    ModelUnavailable,
    RateLimit,
    Transient,
    ProviderUnavailable,
    Quota,
    Auth,
    Task,
}

impl Reason {
    fn provider(self) -> bool {
        matches!(self, Self::ProviderUnavailable | Self::Quota | Self::Auth)
    }
    fn seconds(self) -> u64 {
        match self {
            Self::ModelUnavailable => 1800,
            Self::RateLimit | Self::ProviderUnavailable => 60,
            Self::Transient => 10,
            Self::Quota | Self::Auth => 3600,
            Self::Task => 0,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Failure {
    pub(super) kind: Reason,
    retry_after_secs: Option<u64>,
    rejected: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Allocation {
    // Older readers tolerate optional allocation metadata, but deny unknown route keys.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) category: Option<crate::Category>,
    #[serde(deserialize_with = "stored_route")]
    pub(super) route: Request,
    pub(super) target: Target,
    pub(super) fallback: bool,
    pub(super) failure: Option<Failure>,
    until: Option<u64>,
}

impl Allocation {
    pub(super) fn validate(&self, status: &Status, ack: bool) -> Result<()> {
        check_text(&self.target.provider_instance_id)?;
        check_text(&self.target.model)?;
        let failed = matches!(status, Status::Failed | Status::Blocked);
        ensure!(
            self.failure.is_some() == failed,
            "failed or blocked attempts require failure.kind"
        );
        ensure!(
            self.until.is_some() == self.failure.as_ref().is_some_and(|f| f.kind.seconds() > 0),
            "missing or inconsistent cooldown"
        );
        if let Some(f) = &self.failure {
            ensure!(ack != f.rejected.is_some(), "inconsistent failure receipt");
            if let Some(reason) = &f.rejected {
                check_text(reason)?;
            }
        }
        ensure!(
            *status != Status::Completed || ack,
            "missing runtime receipt"
        );
        Ok(())
    }
    pub(super) fn finish(
        &mut self,
        failure: Option<Failure>,
        status: &Status,
        ack: bool,
    ) -> Result<()> {
        if !ack {
            check_text(
                failure
                    .as_ref()
                    .and_then(|f| f.rejected.as_deref())
                    .context("missing host receipt: reconcile or document explicit rejection")?,
            )?;
        }
        if let Some(f) = failure {
            ensure!(
                *status != Status::Completed,
                "successful task cannot record failure"
            );
            ensure!(
                !ack || f.rejected.is_none(),
                "acknowledged task cannot be rejected before start"
            );
            let default = f.kind.seconds();
            if default > 0 {
                let secs = f.retry_after_secs.unwrap_or(default);
                ensure!(secs > 0, "expected positive retry_after_secs");
                self.until = Some(now()?.checked_add(secs).context("cooldown overflow")?);
            } else {
                ensure!(
                    f.retry_after_secs.is_none(),
                    "task failures have no cooldown"
                );
            }
            self.failure = Some(f);
        }
        Ok(())
    }
}

pub(super) fn exhausted(history: &[Attempt]) -> bool {
    history.len() >= 2
        && history
            .iter()
            .rev()
            .take(2)
            .all(|a| matches!(a.status, Status::Failed | Status::Blocked))
}

#[derive(Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Limits {
    global: usize,
    per_provider: usize,
    per_model: usize,
    implementation: usize,
    heavy: usize,
    visual: usize,
    providers: BTreeMap<String, usize>,
    models: BTreeMap<String, usize>,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            global: 4,
            per_provider: 2,
            per_model: 2,
            implementation: 2,
            heavy: 1,
            visual: 1,
            providers: BTreeMap::new(),
            models: BTreeMap::new(),
        }
    }
}

#[derive(Serialize)]
struct Slot {
    request: String,
    provider: String,
    model: String,
    implementation: bool,
    heavy: bool,
    visual: bool,
    exclusive: Vec<String>,
}
impl Slot {
    fn new(a: &Allocation, kind: Kind, request: &str) -> Self {
        Self {
            request: request.to_owned(),
            provider: a.target.provider_instance_id.clone(),
            model: a.target.model.clone(),
            implementation: kind == Kind::Build,
            heavy: a.route.heavy,
            visual: a.route.visual || a.route.role == "visual_reviewer",
            exclusive: a.route.exclusive.clone(),
        }
    }
}

#[derive(Serialize)]
struct Cooldown {
    provider: String,
    model: Option<String>,
    reason: Reason,
    until: u64,
}

#[derive(Serialize, Default)]
pub struct Pool {
    limits: Limits,
    active: Vec<Slot>,
    cooldowns: Vec<Cooldown>,
    heavy_verifications: usize,
}

impl Pool {
    pub(crate) fn load(dir: &Path) -> Result<Self> {
        let config = dir
            .parent()
            .context("missing runtime directory")?
            .join("runtime.json");
        let mut pool = Self::default();
        if config.try_exists()? {
            pool.limits =
                serde_json::from_reader(File::open(config)?).context("invalid runtime.json")?;
        }
        if !dir.try_exists()? {
            return Ok(pool);
        }
        let time = now()?;
        for sub in fs::read_dir(dir)? {
            let sub = sub?;
            if !sub.file_type()?.is_dir() {
                continue;
            }
            for file in fs::read_dir(sub.path())? {
                let file = file?;
                if file.file_name().to_string_lossy().ends_with(".heavy.lock") {
                    let marker = File::options().read(true).write(true).open(file.path())?;
                    match marker.try_lock() {
                        Ok(()) => (),
                        Err(std::fs::TryLockError::WouldBlock) => pool.heavy_verifications += 1,
                        Err(e) => return Err(e.into()),
                    }
                    continue;
                }
                if !file
                    .file_name()
                    .to_string_lossy()
                    .ends_with(".runtime.json")
                {
                    continue;
                }
                let run: Run =
                    serde_json::from_reader(File::open(file.path())?).with_context(|| {
                        format!("unreadable runtime state {}", file.path().display())
                    })?;
                ensure!(run.version == 3, "expected runtime run");
                run.validate()?;
                for attempt in run.tasks.values().flatten() {
                    let a = attempt
                        .allocation
                        .as_ref()
                        .context("missing runtime allocation")?;
                    if attempt.pending() {
                        pool.active
                            .push(Slot::new(a, attempt.kind, &attempt.request));
                    }
                    if let (Some(f), Some(until)) = (&a.failure, a.until)
                        && until > time
                    {
                        pool.cooldowns.push(Cooldown {
                            provider: a.target.provider_instance_id.clone(),
                            model: (!f.kind.provider()).then(|| a.target.model.clone()),
                            reason: f.kind,
                            until,
                        });
                    }
                }
            }
        }
        Ok(pool)
    }

    fn cooling_until(&self, target: &Target) -> Option<u64> {
        self.cooldowns
            .iter()
            .filter(|c| {
                c.provider == target.provider_instance_id
                    && c.model.as_ref().is_none_or(|m| m == &target.model)
            })
            .map(|c| c.until)
            .max()
    }

    pub(crate) fn check_heavy(&self) -> Result<()> {
        ensure!(
            self.active.iter().filter(|s| s.heavy).count() + self.heavy_verifications
                < self.limits.heavy,
            "heavy build capacity exhausted"
        );
        Ok(())
    }

    fn admit(&mut self, s: Slot) -> Result<()> {
        let l = &self.limits;
        ensure!(self.active.len() < l.global, "global capacity exhausted");
        let count =
            |filter: &dyn Fn(&Slot) -> bool| self.active.iter().filter(|a| filter(a)).count();
        ensure!(
            count(&|a| a.provider == s.provider)
                < *l.providers.get(&s.provider).unwrap_or(&l.per_provider),
            "provider capacity exhausted"
        );
        let key = format!("{}/{}", s.provider, s.model);
        ensure!(
            count(&|a| a.provider == s.provider && a.model == s.model)
                < *l.models.get(&key).unwrap_or(&l.per_model),
            "model capacity exhausted"
        );
        ensure!(
            !s.implementation || count(&|a| a.implementation) < l.implementation,
            "implementation capacity exhausted"
        );
        if s.heavy {
            self.check_heavy()?;
        }
        ensure!(
            !s.visual || count(&|a| a.visual) < l.visual,
            "visual capacity exhausted"
        );
        for id in &s.exclusive {
            check_text(id)?;
            ensure!(
                !self.active.iter().any(|a| a.exclusive.contains(id)),
                "exclusive resource busy: {id}"
            );
        }
        self.active.push(s);
        Ok(())
    }
}

pub(crate) struct Admission {
    routes: Routes,
    pub(crate) pool: Pool,
}

impl Admission {
    pub(super) fn reserve(
        &mut self,
        request: &str,
        mut route: Request,
        kind: Kind,
        history: &[Attempt],
    ) -> Result<Allocation> {
        if exhausted(history) {
            check_text(
                route
                    .retry_approval
                    .as_deref()
                    .context("retry exhausted; explicit approval required")?,
            )?;
        }
        if let Some(last) = history.last() {
            ensure!(last.kind == kind, "cannot change task kind");
            if last.status != Status::Completed {
                if route.category.is_none() {
                    route.category = last.allocation.as_ref().and_then(|a| a.category);
                }
                let prior = &last
                    .allocation
                    .as_ref()
                    .context("missing prior allocation")?
                    .route;
                route.heavy |= prior.heavy;
                route.visual |= prior.visual || prior.role == "visual_reviewer";
                for id in &prior.exclusive {
                    if !route.exclusive.contains(id) {
                        route.exclusive.push(id.clone());
                    }
                }
            }
            if kind == Kind::Build && last.status != Status::Completed {
                check_text(
                    route
                        .inspection
                        .as_deref()
                        .context("inspect changes before retrying a build")?,
                )?;
            }
        }
        let role = self
            .routes
            .roles
            .get(&route.role)
            .context("unknown routing role")?;
        ensure!(
            role.get("blocked").and_then(|b| b.as_bool()) != Some(true),
            "role disabled by model policy"
        );
        let primary: Candidate = serde_json::from_value(role.clone())?;
        let backups: Vec<Candidate> = serde_json::from_value(role["trustedFallbacks"].clone())?;
        let mut earliest = u64::MAX;
        for (i, candidate) in std::iter::once(primary).chain(backups).enumerate() {
            let mut target = candidate.target;
            if let Some(eligible) = &route.eligible
                && !eligible.iter().any(|e| {
                    e.provider_instance_id == target.provider_instance_id && e.model == target.model
                })
            {
                continue;
            }
            if let Some(until) = self.pool.cooling_until(&target) {
                earliest = earliest.min(until);
                continue;
            }
            if let Some(mode) = &route.mode {
                check_text(mode)?;
                if let Some(options) = candidate.modes.get(mode) {
                    target.options = options.clone();
                }
            }
            let allocation = Allocation {
                category: route.category.take(),
                route,
                target,
                fallback: i > 0 || role["fallbackPromoted"] == true,
                failure: None,
                until: None,
            };
            self.pool.admit(Slot::new(&allocation, kind, request))?;
            return Ok(allocation);
        }
        ensure!(
            earliest != u64::MAX,
            "no approved target matches host capabilities"
        );
        bail!("all approved targets cooling until at least {earliest} (Unix seconds)")
    }
}
