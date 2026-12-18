use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
    thread,
};
use tempfile::TempDir;

struct Fixture {
    dir: TempDir,
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("working tree");
        fs::create_dir(&root).unwrap();
        let f = Self { dir, root };
        f.git(&["init", "-q", "-b", "main"]);
        f.write(".gitignore", "ignored\n");
        f.write("sample", "base");
        f.git(&["add", "."]);
        f.git(&["commit", "-qm", "baseline"]);
        f
    }

    fn command(&self, program: &str) -> Command {
        let mut c = Command::new(program);
        c.current_dir(&self.root)
            .env("HOME", self.dir.path())
            .env("USERPROFILE", self.dir.path())
            .env(
                "T3_AGENT_TEAMS_CONFIG",
                self.dir.path().join("routing.json"),
            )
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", self.dir.path().join("empty"));
        c
    }
    fn git(&self, args: &[&str]) {
        assert!(
            self.command("git")
                .args(["-c", "user.name=Test", "-c", "user.email=t@example.org"])
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    }
    fn write(&self, file: &str, data: &str) {
        fs::write(self.root.join(file), data).unwrap();
    }
    fn cli(&self, args: &[&str], input: Value) -> Result<Value, String> {
        self.invoke(args, input, 0)
    }
    fn invoke(&self, args: &[&str], input: Value, code: i32) -> Result<Value, String> {
        let mut cmd = self.command(env!("CARGO_BIN_EXE_agent-teams"));
        if !matches!(
            args[0],
            "snapshot" | "runtime" | "guide" | "knowledge" | "metrics"
        ) {
            cmd.arg(args[0])
                .args(["--thread", "mcp:launch:/../thread", "--run", "run-1"])
                .args(&args[1..]);
        } else {
            cmd.args(args);
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        if !input.is_null() {
            child
                .stdin
                .take()
                .unwrap()
                .write_all(input.to_string().as_bytes())
                .unwrap();
        }
        let output = child.wait_with_output().unwrap();
        if output.status.code() != Some(code) {
            return Err(format!(
                "{} {} {}",
                output.status,
                String::from_utf8_lossy(&output.stderr),
                String::from_utf8_lossy(&output.stdout)
            ));
        }
        Ok(serde_json::from_slice(&output.stdout).unwrap())
    }
    fn snapshot(&self) -> Value {
        self.cli(&["snapshot"], Value::Null).unwrap()["id"].clone()
    }
    fn init(&self) -> Value {
        self.cli(&["init"], Value::Null).unwrap()["baseline"]["id"].clone()
    }
    fn update(&self, n: u64, data: Value) -> Result<Value, String> {
        self.cli(
            &["checkpoint", "--revision", &n.to_string(), "--spec", "v1"],
            data,
        )
    }
    fn resume(&self, spec: &str) -> Value {
        self.cli(&["resume", "--spec", spec], Value::Null).unwrap()
    }
    fn brief(&self, spec: &str) -> Value {
        self.cli(&["resume", "--brief", "--spec", spec], Value::Null)
            .unwrap()
    }
}

#[path = "cases/delivery.rs"]
mod delivery;
#[path = "cases/insights.rs"]
mod insights;
#[path = "cases/review.rs"]
mod review;
#[path = "cases/runtime.rs"]
mod runtime;

fn dispatch(task: &str, request: &str, snapshot: &Value) -> Value {
    json!({"event":"dispatch","kind":"review","task":task,"request":request,"wave":"blind","snapshot":snapshot})
}

#[test]
fn brief_tracks_only_latest_attempts_without_replaying_or_mutating_state() {
    let f = Fixture::new();
    let id = f.init();
    let empty = f.brief("v1");
    assert_eq!(empty["tasks"], json!({}));
    assert_eq!(empty["revision"], 0);
    assert!(empty.get("delivery").is_none());
    f.update(
        0,
        json!({"phase":"review","next":"collect","spend":["repair"],
        "events":[dispatch("logic","old-request",&id),dispatch("global","b",&id),
        {"event":"finish","request":"old-request","status":"failed","note":"private failure"}]}),
    )
    .unwrap();
    f.update(
        1,
        json!({"events":[dispatch("logic","retry",&id),
        {"event":"ack","request":"retry","host":"host-2"}]}),
    )
    .unwrap();
    f.write("sample", "new");
    let full = f.resume("v2");
    let brief = f.brief("v2");
    assert_eq!(f.resume("v2"), full);
    assert_eq!(brief["current"], full["current"]);
    for field in ["revision", "scope", "phase", "next", "spent"] {
        assert_eq!(brief[field], full["state"][field]);
    }
    assert_eq!(brief["repair_rounds_remaining"], 0);
    assert_eq!(brief["baseline_changed"], true);
    assert_eq!(
        brief["tasks"]["logic"],
        json!({
            "request":"retry", "host":"host-2", "wave":"blind", "status":"running", "kind":"review",
            "attempts":2, "action":"reconcile_host", "spec_matches":false,
            "input_matches":false,"output_matches":null
        })
    );
    let pending = &brief["tasks"]["global"];
    assert_eq!(pending["host"], Value::Null);
    assert_eq!(pending["status"], "dispatching");
    assert_eq!(pending["action"], full["actions"]["global"]);
    assert!(brief.get("state").is_none());
    for text in ["old-request", "private failure", "accepted", "guidance"] {
        assert!(!brief.to_string().contains(text));
    }
}

#[test]
fn independent_review_survives_interruption_and_respects_snapshot_and_spec() {
    let f = Fixture::new();
    let id = f.init();
    f.update(
        0,
        json!({"phase":"review","next":"collect","spend":["repair","plan_review"],
        "events":[dispatch("logic","a",&id),dispatch("global","b",&id)]}),
    )
    .unwrap();
    assert_eq!(f.resume("v1")["actions"]["logic"], "reconcile_host");
    assert!(
        f.update(1, json!({"events":[dispatch("logic","duplicate",&id)]}))
            .is_err()
    );
    f.update(
        1,
        json!({"events":[{"event":"ack","request":"a","host":"child:1"},
        {"event":"finish","request":"a","status":"completed","note":"review ref"},
        {"event":"finish","request":"b","status":"failed","note":"provider rejected"}]}),
    )
    .unwrap();
    let r = f.resume("v1");
    assert_eq!(
        r["actions"],
        json!({"logic":"reuse","global":"retry_candidate"})
    );
    assert_eq!(r["repair_rounds_remaining"], 0);
    assert_eq!(r["state"]["tasks"]["logic"][0]["host"], "child:1");
    assert_eq!(
        f.resume("v2")["actions"],
        json!({"logic":"stale","global":"replan"})
    );
    f.write("new file", "x");
    assert_eq!(f.resume("v1")["actions"]["logic"], "stale");
    assert!(
        f.update(2, json!({"events":[dispatch("global","c",&id)]}))
            .is_err()
    );
    fs::remove_file(f.root.join("new file")).unwrap();
    assert!(f.update(2, json!({"spend":["repair"]})).is_err());
    assert!(
        f.update(2, json!({"events":[dispatch("global","b",&id)]}))
            .is_err()
    );
    f.update(
        2,
        json!({"spend":["visual_repair"],"events":[dispatch("global","c",&id),
        {"event":"ack","request":"c","host":"child:2"}]}),
    )
    .unwrap();
    let r = f.resume("v1");
    assert_eq!(r["actions"]["global"], "reconcile_host");
    assert_eq!(r["state"]["tasks"]["global"].as_array().unwrap().len(), 2);
    assert_eq!(r["repair_rounds_remaining"], 0);
}

#[test]
fn build_output_is_explicit_and_no_failed_writer_is_replayed() {
    let f = Fixture::new();
    let id = f.init();
    let mut start = dispatch("builder", "a", &id);
    start["kind"] = json!("build");
    f.update(0, json!({"events":[start]})).unwrap();
    f.write("sample", "edited");
    let mut finish = json!({"event":"finish","request":"a","status":"completed","output":"invalid","note":"built"});
    assert!(f.update(1, json!({"events":[finish]})).is_err());
    finish["output"] = f.snapshot();
    f.write("sample", "later change");
    f.update(1, json!({"events":[finish]})).unwrap();
    assert_eq!(f.resume("v1")["actions"]["builder"], "stale");
    f.write("sample", "edited");
    assert_eq!(f.resume("v1")["actions"]["builder"], "reuse");
    let brief = f.brief("v1");
    let task = &brief["tasks"]["builder"];
    assert_eq!(task["action"], "reuse");
    assert_eq!(task["input_matches"], false);
    assert_eq!(task["output_matches"], true);
    assert_eq!(f.brief("v2")["tasks"]["builder"]["action"], "stale");
    start["request"] = json!("b");
    start["snapshot"] = finish["output"].clone();
    f.update(2,json!({"events":[start,{"event":"finish","request":"b","status":"failed","note":"partial"}]})).unwrap();
    let r = f.resume("v1");
    assert_eq!(r["actions"]["builder"], "inspect_changes");
    assert_eq!(
        f.brief("v1")["tasks"]["builder"]["action"],
        "inspect_changes"
    );
    assert_ne!(r["state"]["tasks"]["builder"][0]["output"], id);
}

#[test]
fn intent_to_add_changes_the_snapshot_even_for_empty_files() {
    let f = Fixture::new();
    f.write("empty", "");
    f.git(&["add", "-N", "empty"]);
    let pending = f.snapshot();
    f.git(&["add", "empty"]);
    assert_ne!(pending, f.snapshot());
}

#[test]
fn conflicting_host_receipts_fail_atomically_and_restart_limit_survives() {
    let f = Fixture::new();
    let id = f.init();
    f.update(
        0,
        json!({"events":[dispatch("logic","a",&id),dispatch("global","b",&id)]}),
    )
    .unwrap();
    assert!(
        f.update(
            1,
            json!({"events":[{"event":"ack","request":"a","host":"same"},
        {"event":"ack","request":"b","host":"same"}]})
        )
        .is_err()
    );
    f.update(1, json!({"spend":["restart"]})).unwrap();
    f.update(2, json!({"spend":["restart"]})).unwrap();
    assert!(f.update(3, json!({"spend":["restart"]})).is_err());
}

#[test]
fn content_index_ref_and_untracked_files_are_separate_inputs() {
    let f = Fixture::new();
    let base = f.snapshot();
    f.write("ignored", "excluded");
    assert_eq!(base, f.snapshot());
    f.write("sample", "edit");
    let unstaged = f.snapshot();
    assert_ne!(base, unstaged);
    f.git(&["add", "sample"]);
    assert_ne!(unstaged, f.snapshot());
    f.write("sample", "base");
    assert_ne!(base, f.snapshot());
    f.git(&["restore", "--staged", "sample"]);
    assert_eq!(base, f.snapshot());
    f.git(&["switch", "-qc", "other"]);
    assert_ne!(base, f.snapshot());
    fs::remove_file(f.root.join("sample")).unwrap();
    let deleted = f.snapshot();
    f.write("space 雪", "one");
    let created = f.snapshot();
    assert_ne!(deleted, created);
    f.write("space 雪", "two");
    assert_ne!(created, f.snapshot());
}

#[test]
fn stale_writers_invalid_batches_and_duplicate_init_do_not_overwrite() {
    let f = Fixture::new();
    f.init();
    assert!(f.cli(&["init"], Value::Null).is_err());
    assert!(
        f.update(
            0,
            json!({"phase":"bad","events":[{"event":"ack","request":"missing","host":"h"}]})
        )
        .is_err()
    );
    assert_eq!(f.resume("v1")["state"]["phase"], "init");
    thread::scope(|s| {
        let a = s.spawn(|| f.update(0, json!({"next":"first"})));
        let b = s.spawn(|| f.update(0, json!({"next":"second"})));
        assert_ne!(a.join().unwrap().is_ok(), b.join().unwrap().is_ok());
    });
    assert!(f.update(0, json!({"next":"stale"})).is_err());
    assert_eq!(f.resume("v1")["state"]["revision"], 1);
}

#[test]
fn other_threads_runs_worktrees_and_corrupt_state_are_isolated() {
    let f = Fixture::new();
    let id = f.init();
    f.update(0,json!({"events":[dispatch("logic","a",&id),{"event":"finish","request":"a","status":"completed","note":"checked"}]})).unwrap();
    let repo = agent_teams_core::Repo::open(&f.root).unwrap();
    assert_eq!(
        agent_teams_core::Store::list(&repo, f.dir.path(), "mcp:launch:/../thread").unwrap(),
        ["run-1"]
    );
    assert!(
        agent_teams_core::Store::list(&repo, f.dir.path(), "other")
            .unwrap()
            .is_empty()
    );
    for (thread, run) in [("another", "run-1"), ("mcp:launch:/../thread", "another")] {
        assert!(
            agent_teams_core::Store::open(&repo, f.dir.path(), thread.into(), run.into())
                .unwrap()
                .load()
                .is_err()
        );
    }
    f.git(&["worktree", "add", "-q", "--detach", "../linked", "HEAD"]);
    assert!(
        f.cli(
            &["resume", "--repo", "../linked", "--spec", "v1"],
            Value::Null
        )
        .is_err()
    );
    let dir = f.dir.path().join(".t3/agent-teams/runs").join(repo.key());
    let state = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.extension().unwrap() == "json")
        .unwrap();
    let mut data: Value = serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
    data["tasks"]["logic"][0]["input"] = json!("a".repeat(64));
    fs::write(&state, data.to_string()).unwrap();
    assert!(
        f.cli(&["resume", "--spec", "v1"], Value::Null)
            .unwrap_err()
            .contains("read-only snapshot mismatch")
    );
    fs::write(&state, "{broken").unwrap();
    assert!(f.update(1, json!({"next":"overwrite"})).is_err());
    assert_eq!(fs::read_to_string(state).unwrap(), "{broken");
    agent_teams_core::Store::open(&repo, f.dir.path(), "other".into(), "healthy".into())
        .unwrap()
        .init()
        .unwrap();
    assert_eq!(
        agent_teams_core::Store::list(&repo, f.dir.path(), "other").unwrap(),
        ["healthy"]
    );
}
