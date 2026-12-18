use super::{Fixture, dispatch};
use serde_json::{Value, json};

fn contract() -> Value {
    json!({"spec":"v1","tier":"S","lead_family":"gpt","tasks":[{"name":"build","role":"builder","paths":["sample","src/"]}],
        "gates":[{"name":"test","argv":["git","diff","--check"]}]})
}
fn report() -> Value {
    json!({"family":"gpt","changed_files":[],"evidence":["test log 1"],"unverified":[],"blockers":[],"findings":[]})
}

impl Fixture {
    fn contract(&self, c: Value) -> Value {
        self.cli(&["init", "--contract"], c).unwrap()["baseline"]["id"].clone()
    }
    fn verify(&self, n: u64, argv: &[&str], code: i32) -> Value {
        let revision = n.to_string();
        let mut args = vec![
            "verify",
            "--revision",
            &revision,
            "--spec",
            "v1",
            "--gate",
            "test",
            "--",
        ];
        args.extend(argv);
        self.invoke(&args, Value::Null, code).unwrap()
    }
    fn check(&self, code: i32) -> Value {
        self.invoke(&["check", "--spec", "v1"], Value::Null, code)
            .unwrap()
    }
    fn build(&self, base: Value, report: Value) {
        let mut start = dispatch("build", "b", &base);
        start["kind"] = json!("build");
        self.update(0, json!({"events":[start]})).unwrap();
        self.write("sample", "after");
        self.update(1,json!({"events":[{"event":"finish","request":"b","status":"completed","output":self.snapshot(),"note":"built","report":report}]})).unwrap();
    }
}
fn issue(v: &Value, code: &str) -> bool {
    v["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["code"] == code)
}
fn builder() -> Value {
    let mut r = report();
    r["changed_files"] = json!(["sample"]);
    r
}

#[test]
fn legacy_and_unfrozen_work_never_pass() {
    let f = Fixture::new();
    let mut bad = contract();
    bad["tasks"][0]["paths"] = json!(["src/../"]);
    assert!(f.cli(&["init", "--contract"], bad).is_err());
    let mut bad = contract();
    bad["tier"] = json!("L");
    assert!(f.cli(&["init", "--contract"], bad).is_err());
    f.init();
    assert!(issue(&f.check(2), "missing_contract"));
    assert!(f.cli(&["init", "--contract"], contract()).is_err());
}

#[test]
fn dirty_baseline_fresh_gate_and_real_paths() {
    let f = Fixture::new();
    f.write("src-other", "existing user edit");
    let id = f.contract(contract());
    assert!(issue(&f.check(2), "missing"));
    assert_eq!(
        f.brief("v1")["delivery"],
        json!({
            "spec_matches":true,"not_started":["build"],"gates_to_verify":["test"],"unresolved_findings":0
        })
    );
    f.build(id, builder());
    assert!(issue(&f.check(2), "gate_not_current"));
    assert!(
        f.cli(
            &[
                "verify",
                "--revision",
                "2",
                "--spec",
                "v1",
                "--gate",
                "test",
                "--",
                "git",
                "status"
            ],
            Value::Null
        )
        .is_err()
    );
    let gate = f.verify(2, &["git", "diff", "--check"], 0);
    assert_eq!(gate["exit_code"], 0);
    assert_eq!(gate["revision"], 4);
    let brief = f.brief("v1");
    assert_eq!(brief["delivery"]["gates_to_verify"], json!([]));
    assert_eq!(brief["delivery"]["not_started"], json!([]));
    for text in ["accepted", "argv", "test log 1", "baseline_files", "report"] {
        assert!(!brief.to_string().contains(text));
    }
    let mismatch = f.brief("v2");
    assert_eq!(mismatch["delivery"]["spec_matches"], false);
    assert_eq!(mismatch["delivery"]["gates_to_verify"], json!(["test"]));
    assert_eq!(f.check(0)["changed_files"], json!(["sample"]));
    assert!(issue(
        &f.invoke(&["check", "--spec", "v2"], Value::Null, 2)
            .unwrap(),
        "spec_mismatch"
    ));
    f.write("src-other", "later edit");
    assert_eq!(
        f.brief("v1")["delivery"]["gates_to_verify"],
        json!(["test"])
    );
    let verdict = f.check(2);
    assert!(issue(&verdict, "out_of_scope") && issue(&verdict, "gate_not_current"));
    f.write("src-other", "existing user edit");
    f.git(&["add", "src-other"]);
    assert!(issue(&f.check(2), "out_of_scope"));
}

#[test]
fn commands_that_edit_files_or_fail_do_not_count() {
    let f = Fixture::new();
    let mut c = contract();
    c["gates"][0]["argv"] = json!(["git", "add", "sample"]);
    let id = f.contract(c);
    f.build(id, builder());
    let result = f.verify(2, &["git", "add", "sample"], 2);
    assert_ne!(result["before"], result["after"]);
    assert!(issue(&f.check(2), "gate_not_current"));
    let f = Fixture::new();
    let mut c = contract();
    c["gates"][0]["argv"] = json!(["git", "config", "--local", "--get", "gate.value"]);
    let id = f.contract(c);
    f.build(id, builder());
    f.git(&["config", "gate.value", "ok"]);
    f.verify(2, &["git", "config", "--local", "--get", "gate.value"], 0);
    assert_eq!(f.check(0)["accepted"], true);
    f.git(&["config", "--unset", "gate.value"]);
    f.verify(4, &["git", "config", "--local", "--get", "gate.value"], 2);
    assert_eq!(
        f.brief("v1")["delivery"]["gates_to_verify"],
        json!(["test"])
    );
    assert!(issue(&f.check(2), "gate_not_current"));
}
#[test]
fn flags_missing_reports_unverified_items_blockers_and_unreported_paths() {
    let f = Fixture::new();
    let id = f.contract(contract());
    f.build(id, Value::Null);
    assert!(issue(&f.check(2), "empty"));
    let f = Fixture::new();
    let id = f.contract(contract());
    let mut r = report();
    r["unverified"] = json!(["readback"]);
    r["blockers"] = json!(["not done"]);
    f.build(id, r);
    let v = f.check(2);
    for code in ["incomplete", "unreported", "blocked"] {
        assert!(issue(&v, code));
    }
}
#[test]
fn double_blind_keeps_older_findings_and_requires_current_approval() {
    let f = Fixture::new();
    let mut c = contract();
    c["tier"] = json!("L");
    c["tasks"] = json!([{"name":"logic","role":"logic"},{"name":"global","role":"global"}]);
    let id = f.contract(c);
    assert!(
        f.update(0, json!({"events":[dispatch("logic","early",&id)]}))
            .is_err()
    );
    f.verify(0, &["git", "diff", "--check"], 0);
    let mut r = report();
    r["findings"] = json!([{"id":"F1","severity":"P1","evidence":"sample:1"}]);
    f.update(
        2,
        json!({"events":[dispatch("logic","a",&id),dispatch("global","b",&id),
        {"event":"ack","request":"a","host":"h1"},
        {"event":"finish","request":"a","status":"completed","note":"review","report":r},
        {"event":"finish","request":"b","status":"completed","note":"review","report":report()}]}),
    )
    .unwrap();
    assert!(issue(&f.check(2), "missing_host"));
    let mut events = vec![dispatch("logic", "c", &id), dispatch("global", "d", &id)];
    for request in ["c", "d"] {
        events.extend([json!({"event":"ack","request":request,"host":format!("host-{request}")}),
            json!({"event":"finish","request":request,"status":"completed","note":"review","report":report()})]);
    }
    f.update(3, json!({"events":events})).unwrap();
    let v = f.check(2);
    assert!(issue(&v, "unresolved") && issue(&v, "same_family_approval_required"));
    assert_eq!(f.brief("v1")["delivery"]["unresolved_findings"], 1);
    f.update(4,json!({"events":[{"event":"resolve","decision":{"request":"a","finding":"F1","snapshot":id,"disposition":"dismissed","evidence":"counterexample"}}]})).unwrap();
    let approved = f
        .invoke(
            &["check", "--spec", "v1", "--same-family-approval", "user:1"],
            Value::Null,
            0,
        )
        .unwrap();
    assert_eq!(approved["same_family"], true);
    assert_eq!(f.brief("v1")["delivery"]["unresolved_findings"], 0);
    assert!(issue(&f.check(2), "same_family_approval_required"));
    f.write("sample", "later");
    assert!(issue(&f.check(2), "stale"));
}

#[test]
fn m_review_needs_global_even_when_user_approves_the_family() {
    let f = Fixture::new();
    let mut c = contract();
    c["tier"] = json!("M");
    c["tasks"] = json!([{"name":"logic","role":"logic"}]);
    let id = f.contract(c);
    f.verify(0, &["git", "diff", "--check"], 0);
    f.update(
        2,
        json!({"events":[dispatch("logic","a",&id),{"event":"ack","request":"a","host":"h"},
        {"event":"finish","request":"a","status":"completed","note":"review","report":report()}]}),
    )
    .unwrap();
    let v = f
        .invoke(
            &["check", "--spec", "v1", "--same-family-approval", "user:1"],
            Value::Null,
            2,
        )
        .unwrap();
    assert!(issue(&v, "missing_global"));
}

#[test]
fn git_verification_must_use_the_snapshotted_worktree() {
    let f = Fixture::new();
    let other = Fixture::new();
    let id = f.contract(contract());
    f.build(id, builder());
    f.write("sample", "trailing space \n");
    let output = f
        .command(env!("CARGO_BIN_EXE_agent-teams"))
        .env("GIT_DIR", other.root.join(".git"))
        .env("GIT_WORK_TREE", &other.root)
        .args([
            "verify",
            "--thread",
            "mcp:launch:/../thread",
            "--run",
            "run-1",
            "--revision",
            "2",
            "--spec",
            "v1",
            "--gate",
            "test",
            "--",
            "git",
            "diff",
            "--check",
        ])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert_ne!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap()["exit_code"],
        0
    );
}

#[test]
fn deletion_only_in_staged_delta_cannot_disappear_from_scope() {
    let f = Fixture::new();
    f.contract(contract());
    f.write("extra", "new");
    f.git(&["add", "extra"]);
    f.git(&["commit", "-qm", "new path"]);
    std::fs::remove_file(f.root.join("extra")).unwrap();
    f.git(&["add", "-u"]);
    let result = f.check(2);
    assert!(issue(&result, "out_of_scope"));
    assert_eq!(result["changed_files"], json!(["extra"]));
}

#[test]
fn serial_double_review_needs_explicit_consent() {
    let f = Fixture::new();
    let mut c = contract();
    c["tier"] = json!("L");
    c["tasks"] = json!([{"name":"logic","role":"logic"},{"name":"global","role":"global"}]);
    let id = f.contract(c);
    f.verify(0, &["git", "diff", "--check"], 0);
    assert!(
        f.update(
            2,
            json!({"events":[dispatch("logic","a",&id),
       {"event":"finish","request":"a","status":"completed","note":"ok","report":report()},
       dispatch("global","b",&id)]})
        )
        .is_err()
    );
}

fn decision(id: &Value, how: &str) -> Value {
    json!({"events":[{"event":"resolve","decision":{"request":"a","finding":"p","snapshot":id,
       "disposition":how,"evidence":"countercheck"}}]})
}

#[test]
fn failed_review_cannot_claim_an_unchanged_fix_or_borrow_visual_budget() {
    let f = Fixture::new();
    let mut c = contract();
    c["tasks"] = json!([{"name":"logic","role":"logic"}]);
    let id = f.contract(c);
    f.verify(0, &["git", "diff", "--check"], 0);
    let mut r = report();
    r["findings"] = json!([{"id":"p","severity":"P1","evidence":"sample:1"}]);
    f.update(2,json!({"events":[dispatch("logic","a",&id),{"event":"finish","request":"a","status":"failed","note":"failed","report":r}]})).unwrap();
    f.update(3, json!({"spend":["visual_repair"]})).unwrap();
    assert!(f.update(4, decision(&id, "fixed")).is_err());
    f.write("sample", "changed");
    let now = f.snapshot();
    assert!(f.update(4, decision(&now, "fixed")).is_err());
    f.update(4, json!({"spend":["repair"]})).unwrap();
    f.write("sample", "base");
    assert!(f.update(5, decision(&id, "fixed")).is_err());
    f.write("sample", "changed");
    f.update(5, decision(&now, "fixed")).unwrap();
}

#[test]
fn plan_adoption_does_not_spend_repair() {
    let f = Fixture::new();
    let mut c = contract();
    c["tasks"] = json!([{"name":"plan","role":"plan"}]);
    let id = f.contract(c);
    let mut r = report();
    r["findings"] = json!([{"id":"p","severity":"P1","evidence":"plan gap"}]);
    f.update(
        0,
        json!({"spend":["plan_review"],"events":[dispatch("plan","a",&id),
        {"event":"finish","request":"a","status":"completed","note":"review","report":r}]}),
    )
    .unwrap();
    f.update(1, decision(&id, "adopted")).unwrap();
    f.verify(2, &["git", "diff", "--check"], 0);
    assert_eq!(f.check(0)["repair_rounds_remaining"], 1);
}

#[test]
fn interrupted_attempt_and_failed_launch_block_previous_success() {
    let f = Fixture::new();
    let mut c = contract();
    c["gates"][0]["argv"] = json!(["agent-teams-nonexistent-command"]);
    let id = f.contract(c);
    f.build(id, builder());
    let result = f.verify(2, &["agent-teams-nonexistent-command"], 2);
    assert!(result["error"].is_string());
    assert!(issue(&f.check(2), "gate_not_current"));

    let f = Fixture::new();
    let id = f.contract(contract());
    f.build(id, builder());
    let mut attempt = f.verify(2, &["git", "diff", "--check"], 0);
    f.check(0);
    // Simulate the on-disk state after the next verify has started, before exit.
    let root = f.dir.path().join(".t3/agent-teams/runs");
    let dir = std::fs::read_dir(root)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let path = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.extension().unwrap() == "json")
        .unwrap();
    let mut data: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    attempt["after"] = Value::Null;
    attempt["exit_code"] = Value::Null;
    attempt["revision"] = json!(5);
    data["revision"] = json!(5);
    data["delivery"]["verifications"]
        .as_array_mut()
        .unwrap()
        .push(attempt);
    let saved = data.to_string();
    std::fs::write(&path, &saved).unwrap();
    assert_eq!(
        f.brief("v1")["delivery"]["gates_to_verify"],
        json!(["test"])
    );
    assert_eq!(std::fs::read_to_string(path).unwrap(), saved);
    assert!(issue(&f.check(2), "gate_not_current"));
}
