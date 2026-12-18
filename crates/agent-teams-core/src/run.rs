use crate::Snapshot;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
pub(crate) mod delivery;
pub(crate) mod metrics;
pub(crate) mod runtime;
use delivery::{Delivery, Report, Resolution};
use runtime::{Admission, Allocation, Failure, Request};

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    pub worktree: String,
    pub thread: String,
    pub run: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Budget {
    PlanReview,
    Repair,
    ReReview,
    VisualRepair,
    Restart,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Status {
    Dispatching,
    Running,
    Completed,
    Blocked,
    Failed,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Review,
    Build,
    Check,
    Research,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Attempt {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    allocation: Option<Allocation>,
    kind: Kind,
    wave: String,
    request: String,
    host: Option<String>,
    status: Status,
    spec: String,
    input: String,
    output: Option<String>,
    note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    report: Option<Report>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    finished_at: Option<u64>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Run {
    pub version: u32,
    pub scope: Scope,
    pub revision: u64,
    baseline: Snapshot,
    phase: String,
    next: String,
    spent: Vec<Budget>,
    tasks: BTreeMap<String, Vec<Attempt>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) delivery: Option<Delivery>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Update {
    #[serde(default)]
    pub(crate) astra_only: bool,
    pub(crate) route_approval: Option<String>,
    phase: Option<String>,
    next: Option<String>,
    #[serde(default)]
    spend: Vec<Budget>,
    #[serde(default)]
    events: Vec<Event>,
}

impl Update {
    pub(crate) fn dispatches(&self) -> bool {
        self.events
            .iter()
            .any(|e| matches!(e, Event::Dispatch { .. }))
    }
    pub(crate) fn settles(&self) -> bool {
        self.events
            .iter()
            .any(|e| matches!(e, Event::Finish { .. }))
    }
    pub(crate) fn needs_snapshot(&self) -> bool {
        self.events
            .iter()
            .any(|event| matches!(event, Event::Dispatch { .. } | Event::Resolve { .. }))
    }
}

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "snake_case", deny_unknown_fields)]
enum Event {
    Dispatch {
        task: String,
        request: String,
        kind: Kind,
        wave: String,
        snapshot: String,
        route: Option<Request>,
    },
    Ack {
        request: String,
        host: String,
    },
    Finish {
        request: String,
        status: Status,
        note: String,
        output: Option<String>,
        report: Option<Report>,
        failure: Option<Failure>,
    },
    Resolve {
        decision: Resolution,
    },
}

#[derive(Serialize)]
pub struct Recovery<'a> {
    pub state: &'a Run,
    pub current: Snapshot,
    pub actions: BTreeMap<&'a str, &'static str>,
    pub repair_rounds_remaining: u8,
}

#[derive(Serialize)]
struct Brief<'a> {
    scope: &'a Scope,
    revision: u64,
    runtime: bool,
    phase: &'a str,
    next: &'a str,
    current: Snapshot,
    baseline_changed: bool,
    spent: &'a [Budget],
    repair_rounds_remaining: u8,
    tasks: BTreeMap<&'a str, TaskBrief<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    delivery: Option<delivery::DeliveryBrief<'a>>,
}

#[derive(Serialize)]
struct TaskBrief<'a> {
    kind: Kind,
    wave: &'a str,
    request: &'a str,
    host: Option<&'a str>,
    status: &'a Status,
    attempts: usize,
    action: &'static str,
    spec_matches: bool,
    input_matches: bool,
    output_matches: Option<bool>,
}

pub(crate) fn check_text(s: &str) -> Result<()> {
    ensure!(
        !s.trim().is_empty() && s.len() <= 4096,
        "expected 1–4096 bytes of nonblank text"
    );
    Ok(())
}

impl Run {
    pub fn guidance(&self) -> Result<BTreeMap<&str, crate::Guidance>> {
        let mut result = BTreeMap::new();
        for attempts in self.tasks.values() {
            if let Some(a) = attempts.last()
                && a.pending()
                && let Some(allocation) = &a.allocation
                && let Some(category) = allocation.category
            {
                result.insert(a.request.as_str(), category.guide(&allocation.route.role)?);
            }
        }
        Ok(result)
    }
    pub(crate) fn new(scope: Scope, baseline: Snapshot) -> Self {
        Self {
            version: 1,
            scope,
            revision: 0,
            baseline,
            phase: "init".into(),
            next: "plan".into(),
            spent: Vec::new(),
            tasks: BTreeMap::new(),
            delivery: None,
        }
    }

    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(
            matches!(
                (self.version, self.delivery.is_some()),
                (1, false) | (2, true) | (3, _)
            ),
            "unsupported state version"
        );
        self.validate_delivery()?;
        let mut counts = BTreeMap::<Budget, usize>::new();
        for &budget in &self.spent {
            let count = counts.entry(budget).or_default();
            *count += 1;
            let limit = if budget == Budget::Restart { 2 } else { 1 };
            ensure!(*count <= limit, "round already spent");
        }
        let mut requests = BTreeSet::new();
        let mut hosts = BTreeSet::new();
        for attempts in self.tasks.values() {
            ensure!(!attempts.is_empty(), "empty task history");
            for (n, a) in attempts.iter().enumerate() {
                ensure!(
                    a.allocation.is_some() == (self.version == 3),
                    "inconsistent runtime allocation"
                );
                ensure!(requests.insert(&a.request), "duplicate request");
                if let Some(host) = &a.host {
                    check_text(host)?;
                    ensure!(hosts.insert(host), "duplicate host task ID");
                }
                ensure!(
                    (a.status == Status::Completed) == a.output.is_some(),
                    "inconsistent output snapshot"
                );
                if let Some(output) = &a.output {
                    blake3::Hash::from_hex(output).context("invalid output snapshot")?;
                    ensure!(
                        a.kind == Kind::Build || output == &a.input,
                        "read-only snapshot mismatch"
                    );
                }
                ensure!(
                    a.status != Status::Running || a.host.is_some(),
                    "missing host ID"
                );
                if let Some(allocation) = &a.allocation {
                    allocation.validate(&a.status, a.host.is_some())?;
                }
                ensure!(
                    n + 1 == attempts.len() || !a.pending(),
                    "superseded pending attempt"
                );
            }
        }
        Ok(())
    }

    pub(crate) fn apply(
        &mut self,
        update: Update,
        spec: &str,
        snapshot: Option<&str>,
        mut admission: Option<&mut Admission>,
    ) -> Result<()> {
        check_text(spec)?;
        let revision = self.revision.checked_add(1).context("revision exhausted")?;
        if let Some(delivery) = &mut self.delivery {
            ensure!(delivery.contract.spec == spec, "contract spec mismatch");
            delivery.prepare_batch(&update, &self.tasks, revision)?;
        }
        if let Some(phase) = update.phase {
            check_text(&phase)?;
            self.phase = phase;
        }
        if let Some(next) = update.next {
            check_text(&next)?;
            self.next = next;
        }
        self.spent.extend(update.spend);
        for event in update.events {
            match event {
                Event::Dispatch {
                    task,
                    request,
                    kind,
                    wave,
                    snapshot: input,
                    route,
                } => {
                    for value in [&task, &request, &wave] {
                        check_text(value)?;
                    }
                    ensure!(
                        Some(input.as_str()) == snapshot,
                        "dispatch snapshot changed"
                    );
                    if let Some(d) = &self.delivery {
                        d.preflight(&task, &input)?;
                        if let Some(r) = &route {
                            d.check_role(&task, &r.role)?;
                        }
                    }
                    let history = self.tasks.entry(task).or_default();
                    if let Some(last) = history.last() {
                        ensure!(
                            !last.pending(),
                            "reconcile existing request before redispatch"
                        );
                    }
                    let allocation = match (admission.as_deref_mut(), route) {
                        (Some(pool), Some(route)) => {
                            route.validate_review_mode(kind, self.delivery.is_some())?;
                            Some(pool.reserve(&request, route, kind, history)?)
                        }
                        (None, None) => None,
                        _ => anyhow::bail!(
                            "runtime dispatch requires --runtime at init and route at dispatch"
                        ),
                    };
                    history.push(Attempt {
                        allocation,
                        kind,
                        wave,
                        request,
                        host: None,
                        status: Status::Dispatching,
                        spec: spec.into(),
                        input,
                        output: None,
                        note: None,
                        report: None,
                        finished_at: None,
                    });
                }
                Event::Ack { request, host } => {
                    check_text(&host)?;
                    let a = self.pending(&request)?;
                    ensure!(
                        a.kind != Kind::Review
                            || !host.trim().to_ascii_lowercase().starts_with("local-"),
                        "review requires a host receipt"
                    );
                    ensure!(
                        a.status == Status::Dispatching,
                        "request already acknowledged"
                    );
                    a.status = Status::Running;
                    a.host = Some(host);
                }
                Event::Finish {
                    request,
                    status,
                    note,
                    output,
                    report,
                    failure,
                } => {
                    check_text(&note)?;
                    let finished_at = self.delivery.as_ref().map(|_| revision);
                    let a = self.pending(&request)?;
                    if let Some(allocation) = &mut a.allocation {
                        allocation.finish(failure, &status, a.host.is_some())?;
                    } else {
                        ensure!(failure.is_none(), "failure metadata requires runtime");
                    }
                    ensure!(
                        matches!(status, Status::Completed | Status::Failed | Status::Blocked),
                        "expected terminal status"
                    );
                    if status == Status::Completed {
                        if a.kind == Kind::Build {
                            // A delayed receipt must keep the actual output, even after later edits.
                            a.output = Some(output.context("build requires output snapshot")?);
                        } else {
                            ensure!(output.is_none(), "read-only work is bound to its input");
                            a.output = Some(a.input.clone());
                        }
                    } else {
                        ensure!(output.is_none(), "only a completed build has output");
                    }
                    a.note = Some(note);
                    a.report = report;
                    a.finished_at = finished_at;
                    a.status = status;
                }
                Event::Resolve { decision } => {
                    self.resolve(decision, snapshot.context("missing decision snapshot")?)?;
                }
            }
        }
        self.revision = revision;
        self.validate()
    }

    fn pending(&mut self, request: &str) -> Result<&mut Attempt> {
        self.tasks
            .values_mut()
            .filter_map(|attempts| attempts.last_mut())
            .find(|a| a.request == request && a.pending())
            .context("unknown or settled request")
    }

    /// Project the same resume decisions without attempt history or report bodies.
    /// This does not evaluate delivery acceptance.
    pub fn resume_brief(&self, spec: &str, current: Snapshot) -> Result<impl Serialize + '_> {
        let recovery = self.resume(spec, current)?;
        let mut tasks = BTreeMap::new();
        for (name, history) in &self.tasks {
            let last = history.last().context("empty task history")?;
            tasks.insert(
                name.as_str(),
                TaskBrief {
                    kind: last.kind,
                    wave: &last.wave,
                    request: &last.request,
                    host: last.host.as_deref(),
                    status: &last.status,
                    attempts: history.len(),
                    action: recovery.actions[name.as_str()],
                    spec_matches: last.spec == spec,
                    input_matches: last.input == recovery.current.id,
                    output_matches: last.output.as_ref().map(|id| id == &recovery.current.id),
                },
            );
        }
        Ok(Brief {
            scope: &self.scope,
            revision: self.revision,
            runtime: self.version == 3,
            phase: &self.phase,
            next: &self.next,
            baseline_changed: self.baseline.id != recovery.current.id,
            delivery: self
                .delivery
                .as_ref()
                .map(|d| d.brief(spec, &recovery.current.id, &self.tasks)),
            current: recovery.current,
            spent: &self.spent,
            repair_rounds_remaining: recovery.repair_rounds_remaining,
            tasks,
        })
    }

    pub fn resume(&self, spec: &str, current: Snapshot) -> Result<Recovery<'_>> {
        check_text(spec)?;
        let mut actions = BTreeMap::new();
        for (task, attempts) in &self.tasks {
            let last = attempts.last().context("empty task history")?;
            let action = match last.status {
                Status::Dispatching | Status::Running => "reconcile_host",
                Status::Failed | Status::Blocked
                    if self.version == 3 && runtime::exhausted(attempts) =>
                {
                    "retry_exhausted"
                }
                Status::Blocked => "blocked",
                Status::Completed
                    if last.spec == spec && last.output.as_ref() == Some(&current.id) =>
                {
                    "reuse"
                }
                Status::Completed => "stale",
                Status::Failed if last.kind == Kind::Build => "inspect_changes",
                Status::Failed if last.spec == spec && last.input == current.id => {
                    "retry_candidate"
                }
                Status::Failed => "replan",
            };
            actions.insert(task.as_str(), action);
        }
        Ok(Recovery {
            state: self,
            current,
            actions,
            repair_rounds_remaining: u8::from(!self.spent.contains(&Budget::Repair)),
        })
    }
}
impl Attempt {
    fn pending(&self) -> bool {
        matches!(self.status, Status::Running | Status::Dispatching)
    }
}
