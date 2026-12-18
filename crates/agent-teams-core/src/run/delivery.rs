use super::{Attempt, Budget, Event, Kind, Run, Status, Update, check_text};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize, PartialEq)]
enum Tier {
    S,
    M,
    L,
}

#[derive(Serialize, Deserialize, PartialEq, Copy, Clone)]
#[serde(rename_all = "snake_case")]
enum Role {
    Builder,
    Logic,
    Global,
    Visual,
    Check,
    Research,
    Plan,
}

impl Role {
    fn kind(self) -> Kind {
        match self {
            Self::Builder => Kind::Build,
            Self::Research => Kind::Research,
            Self::Check => Kind::Check,
            _ => Kind::Review,
        }
    }
    fn final_review(self) -> bool {
        matches!(self, Self::Logic | Self::Global | Self::Visual)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Requirement {
    name: String,
    role: Role,
    #[serde(default)]
    paths: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Gate {
    name: String,
    argv: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Contract {
    pub(crate) spec: String,
    tier: Tier,
    lead_family: String,
    serial_review_approval: Option<String>,
    tasks: Vec<Requirement>,
    gates: Vec<Gate>,
}

#[derive(Serialize, Deserialize, PartialEq)]
enum Severity {
    P0,
    P1,
    P2,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Finding {
    id: String,
    severity: Severity,
    evidence: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Report {
    family: String,
    changed_files: Vec<String>,
    evidence: Vec<String>,
    blockers: Vec<String>,
    unverified: Vec<String>,
    findings: Vec<Finding>,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Disposition {
    Fixed,
    Dismissed,
    Adopted,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Resolution {
    request: String,
    finding: String,
    disposition: Disposition,
    evidence: String,
    snapshot: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Verification {
    pub revision: u64,
    pub gate: String,
    pub argv: Vec<String>,
    pub before: String,
    pub after: Option<String>,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
}

impl Verification {
    pub fn passed(&self) -> bool {
        self.error.is_none()
            && self.exit_code == Some(0)
            && self.after.as_ref() == Some(&self.before)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Delivery {
    pub(crate) contract: Contract,
    baseline_files: BTreeMap<String, String>,
    pub(crate) verifications: Vec<Verification>,
    resolutions: Vec<Resolution>,
    rounds: BTreeMap<Budget, u64>,
}

#[derive(Serialize)]
pub(super) struct DeliveryBrief<'a> {
    spec_matches: bool,
    not_started: Vec<&'a str>,
    gates_to_verify: Vec<&'a str>,
    unresolved_findings: usize,
}

#[derive(Serialize)]
pub struct Issue {
    code: &'static str,
    subject: String,
}

#[derive(Serialize)]
pub struct Verdict {
    pub accepted: bool,
    revision: u64,
    snapshot: String,
    changed_files: Vec<String>,
    same_family: bool,
    approval: Option<String>,
    repair_rounds_remaining: u8,
    issues: Vec<Issue>,
}

fn check_path(path: &str) -> Result<()> {
    check_text(path)?;
    ensure!(
        !path.contains(['\\', ':', '\0']) && path.split('/').all(|p| !matches!(p, "" | "." | "..")),
        "expected a repository-relative path: {path}"
    );
    Ok(())
}

fn check_family(name: &str) -> Result<()> {
    check_text(name)?;
    ensure!(
        name.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        "use a canonical lowercase family ID"
    );
    Ok(())
}

impl Contract {
    fn validate(&self) -> Result<()> {
        check_text(&self.spec)?;
        check_family(&self.lead_family)?;
        if let Some(consent) = &self.serial_review_approval {
            check_text(consent)?;
        }
        ensure!(
            !self.gates.is_empty() && !self.tasks.is_empty(),
            "declare required tasks and gates"
        );
        let mut names = BTreeSet::new();
        for task in &self.tasks {
            check_text(&task.name)?;
            ensure!(names.insert(&task.name), "duplicate task name");
            if task.role == Role::Builder {
                ensure!(!task.paths.is_empty(), "builder requires paths");
            } else {
                ensure!(
                    task.paths.is_empty(),
                    "read-only task cannot declare writable paths"
                );
            }
            for path in &task.paths {
                check_path(path.strip_suffix('/').unwrap_or(path))?;
            }
        }
        let count = |role| self.tasks.iter().filter(|t| t.role == role).count();
        ensure!(
            count(Role::Global) == 0 || count(Role::Logic) == 1,
            "global review needs logic review"
        );
        ensure!(
            count(Role::Logic) <= 1 && count(Role::Global) <= 1,
            "duplicate review role"
        );
        ensure!(
            self.tier == Tier::S || count(Role::Logic) == 1,
            "missing logic review"
        );
        ensure!(
            self.tier != Tier::L || count(Role::Global) == 1,
            "missing global review"
        );
        names.clear();
        for gate in &self.gates {
            check_text(&gate.name)?;
            ensure!(names.insert(&gate.name), "duplicate gate name");
            ensure!(!gate.argv.is_empty(), "empty command");
            for arg in &gate.argv {
                check_text(arg)?;
            }
        }
        Ok(())
    }
}

impl Requirement {
    fn allows(&self, path: &str) -> bool {
        self.paths.iter().any(|p| {
            if p.ends_with('/') {
                path.starts_with(p)
            } else {
                path == p
            }
        })
    }
}

impl Delivery {
    pub(super) fn check_role(&self, name: &str, role: &str) -> Result<()> {
        let task = self
            .contract
            .tasks
            .iter()
            .find(|t| t.name == name)
            .context("undeclared task")?;
        let ok = match task.role {
            Role::Builder => matches!(role, "builder" | "designer"),
            Role::Logic => "logic_reviewer" == role,
            Role::Global => "global_reviewer" == role,
            Role::Visual => "visual_reviewer" == role,
            Role::Plan => matches!(role, "logic_reviewer" | "global_reviewer"),
            Role::Research | Role::Check => true,
        };
        ensure!(ok, "runtime role conflicts with contract");
        Ok(())
    }
    pub(crate) fn new(
        contract: Contract,
        baseline_files: BTreeMap<String, String>,
    ) -> Result<Self> {
        contract.validate()?;
        Ok(Self {
            contract,
            baseline_files,
            verifications: Vec::new(),
            resolutions: Vec::new(),
            rounds: BTreeMap::new(),
        })
    }

    pub(crate) fn check_command(&self, spec: &str, name: &str, argv: &[String]) -> Result<()> {
        ensure!(self.contract.spec == spec, "contract spec mismatch");
        ensure!(
            self.contract
                .gates
                .iter()
                .any(|g| g.name == name && g.argv == argv),
            "command differs from frozen gate"
        );
        Ok(())
    }

    pub(super) fn prepare_batch(
        &mut self,
        update: &Update,
        tasks: &BTreeMap<String, Vec<Attempt>>,
        revision: u64,
    ) -> Result<()> {
        for budget in &update.spend {
            self.rounds.insert(*budget, revision);
        }
        let name = |role| {
            self.contract
                .tasks
                .iter()
                .find(|t| t.role == role)
                .map(|t| t.name.as_str())
        };
        let (Some(logic), Some(global)) = (name(Role::Logic), name(Role::Global)) else {
            return Ok(());
        };
        let latest = |key: &str| tasks.get(key).and_then(|v| v.last());
        let mut issued = BTreeMap::new();
        let mut observed_result = false;
        for event in &update.events {
            if matches!(event, Event::Finish { .. }) {
                observed_result = true;
            }
            let Event::Dispatch {
                task,
                wave,
                snapshot,
                ..
            } = event
            else {
                continue;
            };
            if task != logic && task != global {
                continue;
            }
            if self.contract.serial_review_approval.is_some() {
                if task == global {
                    ensure!(
                        latest(logic)
                            .is_some_and(|a| a.status == Status::Completed && a.input == *snapshot),
                        "serial global review needs completed logic review"
                    );
                }
                continue;
            }
            ensure!(
                !observed_result && issued.insert(task.as_str(), (wave, snapshot)).is_none(),
                "dispatch both reviews before collecting results"
            );
        }
        // Replace a failed branch without repeating its healthy peer.
        if issued.len() == 1 {
            let (&key, &(wave, snapshot)) = issued.first_key_value().unwrap();
            ensure!(
                latest(key).is_some_and(|a| matches!(a.status, Status::Failed | Status::Blocked)
                    && &a.wave == wave
                    && &a.input == snapshot),
                "dispatch both blind reviews together or retry a failed request on its frozen wave"
            );
        } else {
            ensure!(
                issued.get(logic) == issued.get(global),
                "blind review wave mismatch"
            );
        }
        Ok(())
    }

    fn unresolved(&self, request: &str, finding: &Finding, snapshot: &str) -> bool {
        finding.severity != Severity::P2
            && !self.resolutions.iter().any(|v| {
                v.request == request
                    && v.finding == finding.id
                    && (v.snapshot == snapshot || v.disposition == Disposition::Adopted)
            })
    }

    pub(super) fn brief(
        &self,
        spec: &str,
        snapshot: &str,
        tasks: &BTreeMap<String, Vec<Attempt>>,
    ) -> DeliveryBrief<'_> {
        let spec_matches = self.contract.spec == spec;
        let not_started = self
            .contract
            .tasks
            .iter()
            .filter(|t| !tasks.contains_key(&t.name))
            .map(|t| t.name.as_str())
            .collect();
        let gates_to_verify = self
            .contract
            .gates
            .iter()
            .filter(|g| !spec_matches || !self.gate_passed(&g.name, snapshot))
            .map(|g| g.name.as_str())
            .collect();
        // A later successful attempt does not settle findings from earlier attempts.
        let mut unresolved_findings = 0;
        for attempt in tasks.values().flatten() {
            if let Some(report) = &attempt.report {
                unresolved_findings += report
                    .findings
                    .iter()
                    .filter(|f| self.unresolved(&attempt.request, f, snapshot))
                    .count();
            }
        }
        DeliveryBrief {
            spec_matches,
            not_started,
            gates_to_verify,
            unresolved_findings,
        }
    }

    fn gate_passed(&self, name: &str, snapshot: &str) -> bool {
        self.verifications
            .iter()
            .rev()
            .find(|v| v.gate == name)
            .is_some_and(|v| v.before == snapshot && v.passed())
    }

    pub(super) fn preflight(&self, name: &str, snapshot: &str) -> Result<()> {
        let task = self
            .contract
            .tasks
            .iter()
            .find(|r| r.name == name)
            .context("undeclared task")?;
        if task.role.final_review() {
            for gate in &self.contract.gates {
                ensure!(
                    self.gate_passed(&gate.name, snapshot),
                    "verify {} before final review",
                    gate.name
                );
            }
        }
        Ok(())
    }
}

impl Run {
    // Never dump every tracked path to an agent's context.
    pub fn compact(mut self) -> Self {
        if let Some(d) = &mut self.delivery {
            d.baseline_files.clear();
        }
        self
    }

    pub(super) fn validate_delivery(&self) -> Result<()> {
        let Some(d) = &self.delivery else {
            return Ok(());
        };
        d.contract.validate()?;
        for v in &d.verifications {
            d.check_command(&d.contract.spec, &v.gate, &v.argv)?;
            ensure!(v.revision <= self.revision, "invalid verification revision");
        }
        for (name, attempts) in &self.tasks {
            let task = d
                .contract
                .tasks
                .iter()
                .find(|t| t.name == *name)
                .context("undeclared task")?;
            for a in attempts {
                ensure!(
                    task.role.kind() == a.kind && a.spec == d.contract.spec,
                    "wrong task kind or spec"
                );
                if let Some(report) = &a.report {
                    ensure!(!a.pending(), "report on pending attempt");
                    check_family(&report.family)?;
                    let mut ids = BTreeSet::new();
                    for f in &report.findings {
                        check_text(&f.id)?;
                        check_text(&f.evidence)?;
                        ensure!(ids.insert(&f.id), "duplicate finding");
                    }
                    for path in &report.changed_files {
                        check_path(path)?;
                    }
                    for reference in &report.evidence {
                        check_text(reference)?;
                    }
                }
            }
        }
        Ok(())
    }

    pub(super) fn resolve(&mut self, decision: Resolution, current: &str) -> Result<()> {
        check_text(&decision.evidence)?;
        ensure!(decision.snapshot == current, "stale decision");
        let (task, attempt) = self
            .tasks
            .iter()
            .find_map(|(name, history)| {
                history
                    .iter()
                    .find(|a| a.request == decision.request)
                    .map(|a| (name, a))
            })
            .context("unknown finding request")?;
        ensure!(
            attempt
                .report
                .as_ref()
                .is_some_and(|r| r.findings.iter().any(|f| f.id == decision.finding)),
            "unknown finding"
        );
        let delivery = self.delivery.as_ref().context("missing contract")?;
        let role = delivery
            .contract
            .tasks
            .iter()
            .find(|t| &t.name == task)
            .context("unknown task")?
            .role;
        if decision.disposition == Disposition::Adopted {
            ensure!(
                role == Role::Plan && self.spent.contains(&Budget::PlanReview),
                "adopted requires a plan review"
            );
        }
        if decision.disposition == Disposition::Fixed {
            ensure!(role != Role::Plan, "use adopted for plan findings");
            let budget = if role == Role::Visual {
                Budget::VisualRepair
            } else {
                Budget::Repair
            };
            let finished = attempt.finished_at.context("missing finding revision")?;
            ensure!(
                delivery.rounds.get(&budget).is_some_and(|r| *r > finished)
                    && attempt.output.as_ref().unwrap_or(&attempt.input) != current,
                "fixed requires a subsequent matching repair round and a changed snapshot"
            );
        }
        let d = self.delivery.as_mut().context("missing contract")?;
        ensure!(
            !d.resolutions.iter().any(|v| v.request == decision.request
                && v.finding == decision.finding
                && v.snapshot == current),
            "already resolved"
        );
        d.resolutions.push(decision);
        Ok(())
    }

    pub(crate) fn verdict(
        &self,
        spec: &str,
        snapshot: String,
        files: BTreeMap<String, String>,
        approval: Option<String>,
    ) -> Result<Verdict> {
        check_text(spec)?;
        if let Some(a) = &approval {
            check_text(a)?;
        }
        let mut out = Verdict {
            accepted: false,
            revision: self.revision,
            snapshot,
            changed_files: vec![],
            same_family: false,
            approval,
            repair_rounds_remaining: u8::from(!self.spent.contains(&Budget::Repair)),
            issues: vec![],
        };
        let mut issue = |code, subject: &str| {
            out.issues.push(Issue {
                code,
                subject: subject.into(),
            })
        };
        let Some(d) = &self.delivery else {
            issue("missing_contract", "run");
            return Ok(out);
        };
        let c = &d.contract;
        if c.spec != spec {
            issue("spec_mismatch", spec);
        }
        for gate in &c.gates {
            if !d.gate_passed(&gate.name, &out.snapshot) {
                issue("gate_not_current", &gate.name);
            }
        }
        let mut claimed = BTreeSet::new();
        let mut builders = BTreeSet::new();
        let mut final_build = false;
        let mut logic = None;
        let mut global = None;
        for task in &c.tasks {
            let name = &task.name;
            let Some(history) = self.tasks.get(name) else {
                issue("missing", name);
                continue;
            };
            // New attempts never erase unresolved findings from earlier reviews.
            for a in history {
                if let Some(report) = &a.report {
                    for f in &report.findings {
                        if d.unresolved(&a.request, f, &out.snapshot) {
                            issue("unresolved", &format!("{}/{}", a.request, f.id));
                        }
                    }
                    for path in &report.changed_files {
                        if !task.allows(path) {
                            issue("out_of_scope", path);
                        }
                    }
                }
            }
            let last = history.last().context("empty task history")?;
            match last.status {
                Status::Completed => (),
                Status::Blocked => {
                    issue("blocked", name);
                    continue;
                }
                Status::Failed => {
                    issue("failed", name);
                    continue;
                }
                _ => {
                    issue("pending", name);
                    continue;
                }
            }
            if (task.role.final_review() || task.role == Role::Check)
                && last.output.as_ref() != Some(&out.snapshot)
            {
                issue("stale", name);
            }
            if task.role.final_review()
                && last
                    .host
                    .as_ref()
                    .is_none_or(|h| h.trim().to_ascii_lowercase().starts_with("local-"))
            {
                issue("missing_host", name);
            }
            let Some(report) = &last.report else {
                issue("empty", name);
                continue;
            };
            if report.evidence.is_empty() || !report.unverified.is_empty() {
                issue("incomplete", name);
            }
            if !report.blockers.is_empty() {
                issue("blocked", name);
            }
            match task.role {
                Role::Builder => {
                    builders.insert(&report.family);
                    final_build |= last.output.as_ref() == Some(&out.snapshot);
                    claimed.extend(report.changed_files.iter());
                }
                Role::Logic => logic = Some(&report.family),
                Role::Global => global = Some(&report.family),
                _ => (),
            }
        }
        if !builders.is_empty() && !final_build {
            issue("stale", "build_output");
        }
        if let Some(l) = logic {
            if c.tier == Tier::M
                && l == &c.lead_family
                && (builders.is_empty() || builders.contains(l))
                && global.is_none()
            {
                issue("missing_global", "M");
            }
            out.same_family = global.map_or(l == &c.lead_family, |g| g == l);
            if out.same_family && out.approval.is_none() {
                issue("same_family_approval_required", "review");
            }
        }
        let paths: BTreeSet<_> = d.baseline_files.keys().chain(files.keys()).collect();
        for path in paths {
            if d.baseline_files.get(path) != files.get(path) {
                out.changed_files.push(path.clone());
                if !c.tasks.iter().any(|t| t.allows(path)) {
                    issue("out_of_scope", path);
                } else if !claimed.contains(path) {
                    issue("unreported", path);
                }
            }
        }
        out.accepted = out.issues.is_empty();
        Ok(out)
    }
}
