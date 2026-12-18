use super::Fixture;
use serde_json::{Value, json};
use std::{fs, thread};

fn job(id: &Value, name: &str, req: &str) -> Value {
    json!({"event":"dispatch","kind":"research","task":name,"request":req,"wave":"w","snapshot":id,"route":{"role":"researcher","mode":"deep"}})
}
fn reject(req: &str, kind: &str) -> Value {
    json!({"event":"finish","request":req,"status":"failed","note":"refused",
         "failure":{"kind":kind,"rejected":"provider failed to open"}})
}
fn policy(f: &Fixture, json: Value) {
    fs::write(f.dir.path().join("routing.json"), json.to_string()).unwrap();
}
fn init(f: &Fixture) -> Value {
    f.cli(&["init", "--runtime"], Value::Null).unwrap()["baseline"]["id"].clone()
}
fn pool(f: &Fixture) -> Value {
    f.cli(&["runtime"], Value::Null).unwrap()
}

#[test]
fn routine_review_effort_requires_an_explicit_mode() {
    let f = Fixture::new();
    let id = init(&f);
    let mut standard = super::dispatch("standard", "a", &id);
    standard["route"] = json!({"role":"logic_reviewer"});
    let mut routine = super::dispatch("routine", "b", &id);
    routine["route"] = json!({"role":"logic_reviewer","mode":"routine_review"});
    let run = f
        .update(0, json!({"astra_only":true,"events":[standard,routine]}))
        .unwrap();
    let effort =
        |name: &str| &run["tasks"][name][0]["allocation"]["target"]["options"]["reasoningEffort"];
    assert_eq!(effort("standard"), "xhigh");
    assert_eq!(effort("routine"), "high");
}

#[test]
fn routine_review_cannot_lower_contract_or_research_effort() {
    let f = Fixture::new();
    let id = init(&f);
    let mut request = job(&id, "read", "a");
    request["route"] = json!({"role":"logic_reviewer","mode":"routine_review"});
    assert!(
        f.update(0, json!({"events":[request]}))
            .unwrap_err()
            .contains("non-contract logic review")
    );
    let f = Fixture::new();
    let contract = json!({"spec":"v1","tier":"S","lead_family":"gpt",
        "tasks":[{"name":"plan","role":"plan"}],"gates":[{"name":"diff","argv":["git","diff","--check"]}]});
    let id = f
        .cli(&["init", "--runtime", "--contract"], contract)
        .unwrap()["baseline"]["id"]
        .clone();
    let mut plan = super::dispatch("plan", "b", &id);
    plan["route"] = json!({"role":"logic_reviewer","mode":"routine_review"});
    assert!(
        f.update(0, json!({"events":[plan]}))
            .unwrap_err()
            .contains("non-contract logic review")
    );
    assert_eq!(pool(&f)["active"], json!([]));
}

#[test]
fn whitespace_config_uses_the_global_astra_policy() {
    use std::{io::Write, process::Stdio};
    let f = Fixture::new();
    let id = init(&f);
    fs::write(
        f.dir.path().join(".t3/agent-teams.json"),
        r#"{"temporary":{"profile":"astra-only"}}"#,
    )
    .unwrap();
    let mut child = f
        .command(env!("CARGO_BIN_EXE_agent-teams"))
        .env("T3_AGENT_TEAMS_CONFIG", "   ")
        .args([
            "checkpoint",
            "--thread",
            "mcp:launch:/../thread",
            "--run",
            "run-1",
            "--spec",
            "v1",
            "--revision",
            "0",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(
            json!({"events":[job(&id,"read","x")]})
                .to_string()
                .as_bytes(),
        )
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(result.status.success());
    assert_eq!(pool(&f)["active"][0]["model"], "gpt-6.3-astra");
}

#[test]
fn eligible_only_narrows_the_trusted_set_and_relative_config_is_caller_relative() {
    use std::{io::Write, process::Stdio};
    let f = Fixture::new();
    f.write("routing.json", "{}");
    let id = init(&f);
    policy(
        &f,
        json!({"roles":{"researcher":{"fallbacks":[{"providerInstanceId":"codex","model":"approved"}]}}}),
    );
    let mut event = job(&id, "read", "x");
    event["route"]["eligible"] = json!([{"providerInstanceId":"codex","model":"fake"}]);
    assert!(
        f.update(0, json!({"events":[event]}))
            .unwrap_err()
            .contains("no approved target")
    );
    event["route"]["eligible"] = json!([{"providerInstanceId":"codex","model":"approved"}]);
    let mut child = f
        .command(env!("CARGO_BIN_EXE_agent-teams"))
        .current_dir(f.dir.path())
        .env("T3_AGENT_TEAMS_CONFIG", "routing.json")
        .args([
            "checkpoint",
            "--repo",
            "working tree",
            "--thread",
            "mcp:launch:/../thread",
            "--run",
            "run-1",
            "--spec",
            "v1",
            "--revision",
            "0",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(json!({"events":[event]}).to_string().as_bytes())
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(result.status.success());
    assert_eq!(pool(&f)["active"][0]["model"], "approved");
}

#[test]
fn lost_resource_declarations_fail_closed_and_live_verifications_count() {
    let f = Fixture::new();
    let id = init(&f);
    let dir = fs::read_dir(f.dir.path().join(".t3/agent-teams/runs"))
        .unwrap()
        .filter_map(Result::ok)
        .find(|e| e.path().is_dir())
        .unwrap()
        .path();
    let path = fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .find(|p| p.extension().unwrap() == "json")
        .unwrap();
    let marker = fs::File::create(dir.join("verification.heavy.lock")).unwrap();
    marker.lock().unwrap();
    let mut event = job(&id, "read", "a");
    event["route"]["heavy"] = json!(true);
    assert!(
        f.update(0, json!({"events":[event]}))
            .unwrap_err()
            .contains("heavy build capacity")
    );
    drop(marker);
    f.update(0, json!({"events":[event]})).unwrap();
    let mut state: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    state["tasks"]["read"][0]["allocation"]["route"]
        .as_object_mut()
        .unwrap()
        .remove("exclusive");
    fs::write(path, state.to_string()).unwrap();
    assert!(f.cli(&["runtime"], Value::Null).is_err());
}

#[test]
fn damaged_run_blocks_new_work_but_not_settlement() {
    let f = Fixture::new();
    let id = init(&f);
    f.update(0, json!({"events":[job(&id,"read","a")]}))
        .unwrap();
    let dir = fs::read_dir(f.dir.path().join(".t3/agent-teams/runs"))
        .unwrap()
        .filter_map(Result::ok)
        .find(|e| e.path().is_dir())
        .unwrap()
        .path();
    fs::write(dir.join("broken.runtime.json"), "{").unwrap();
    assert!(
        f.update(1, json!({"events":[job(&id,"other","b")]}))
            .unwrap_err()
            .contains("unreadable runtime")
    );
    f.update(1, json!({"events":[reject("a","task")]})).unwrap();
}

#[test]
fn cooldown_expires_and_untrusted_overrides_require_approval() {
    let f = Fixture::new();
    let id = init(&f);
    f.update(0, json!({"events":[job(&id,"read","a")]}))
        .unwrap();
    f.update(1, json!({"events":[reject("a","transient")]}))
        .unwrap();
    assert!(
        f.update(2, json!({"events":[job(&id,"read","b")]}))
            .unwrap_err()
            .contains("cooling")
    );
    let dir = fs::read_dir(f.dir.path().join(".t3/agent-teams/runs"))
        .unwrap()
        .filter_map(Result::ok)
        .find(|e| e.path().is_dir())
        .unwrap()
        .path();
    let path = fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .find(|p| p.extension().unwrap() == "json")
        .unwrap();
    let mut v: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    v["tasks"]["read"][0]["allocation"]["until"] = json!(1);
    fs::write(path, v.to_string()).unwrap();
    assert_eq!(pool(&f)["cooldowns"], json!([]));
    f.write(
        ".t3-agent-teams.json",
        r#"{"roles":{"researcher":{"model":"override"}}}"#,
    );
    let id = f.snapshot();
    assert!(
        f.update(2, json!({"events":[job(&id,"read","b")]}))
            .unwrap_err()
            .contains("route_approval")
    );
    let r = f
        .update(
            2,
            json!({"route_approval":"user-confirmed","events":[job(&id,"read","b")]}),
        )
        .unwrap();
    assert_eq!(
        r["tasks"]["read"][1]["allocation"]["target"]["model"],
        "override"
    );
}

#[test]
fn brief_spec_drift_keeps_the_original_contract_and_reservation() {
    let f = Fixture::new();
    let c = json!({"spec":"v1","tier":"S","lead_family":"gpt","tasks":[{"name":"read","role":"research"}],
        "gates":[{"name":"diff","argv":["git","diff","--check"]}]});
    let id = f.cli(&["init", "--contract", "--runtime"], c).unwrap()["baseline"]["id"].clone();
    f.update(0, json!({"astra_only":true,"events":[job(&id,"read","a")]}))
        .unwrap();
    let brief = f.brief("v2");
    assert_eq!(brief["runtime"], true);
    assert_eq!(brief["delivery"]["spec_matches"], false);
    assert_eq!(brief["tasks"]["read"]["action"], "reconcile_host");
    assert_eq!(brief["tasks"]["read"]["spec_matches"], false);
    let settle = json!({"events":[{"event":"ack","request":"a","host":"host-a"},
        {"event":"finish","request":"a","status":"completed","note":"result"}]});
    assert!(
        f.cli(
            &["checkpoint", "--revision", "1", "--spec", "v2"],
            settle.clone()
        )
        .unwrap_err()
        .contains("contract spec mismatch")
    );
    assert_eq!(pool(&f)["active"].as_array().unwrap().len(), 1);
    f.update(1, settle).unwrap();
    assert_eq!(pool(&f)["active"], json!([]));
    assert_eq!(f.brief("v2")["tasks"]["read"]["action"], "stale");
}

#[test]
fn runtime_limits_reload_and_cover_verification_and_model() {
    let f = Fixture::new();
    let c = json!({"spec":"v1","tier":"S","lead_family":"gpt","tasks":[{"name":"read","role":"research"}],
        "gates":[{"name":"diff","argv":["git","diff","--check"]}]});
    let id = f.cli(&["init", "--contract", "--runtime"], c).unwrap()["baseline"]["id"].clone();
    let cfg = f.dir.path().join(".t3/agent-teams/runtime.json");
    fs::write(&cfg, r#"{"models":{"codex/gpt-6.3-astra":0}}"#).unwrap();
    let mut r = job(&id, "read", "a");
    r["route"]["heavy"] = json!(true);
    assert!(
        f.update(0, json!({"astra_only":true,"events":[r]}))
            .unwrap_err()
            .contains("model capacity")
    );
    fs::write(&cfg, "{}").unwrap();
    f.update(0, json!({"astra_only":true,"events":[r]}))
        .unwrap();
    let verify = |revision: &str| {
        f.cli(
            &[
                "verify",
                "--heavy",
                "--revision",
                revision,
                "--spec",
                "v1",
                "--gate",
                "diff",
                "--",
                "git",
                "diff",
                "--check",
            ],
            Value::Null,
        )
    };
    assert!(verify("1").unwrap_err().contains("heavy build capacity"));
    f.update(1, json!({"events":[reject("a","task")]})).unwrap();
    verify("2").unwrap();
    assert_eq!(pool(&f)["heavy_verifications"], 0);
}

#[test]
fn model_and_provider_cooldowns_are_distinct_and_trusted() {
    let f = Fixture::new();
    let id = init(&f);
    policy(
        &f,
        json!({"roles":{"researcher":{"fallbacks":[
            {"providerInstanceId":"antigravity","model":"backup","options":{"thought_level":"high"}},
            {"providerInstanceId":"codex","model":"astra","modes":{"deep":{"reasoningEffort":"xhigh"}}}
        ]}}}),
    );
    f.update(0, json!({"events":[job(&id,"read","a")]}))
        .unwrap();
    f.update(1, json!({"events":[reject("a","model_unavailable")]}))
        .unwrap();
    let r = f
        .update(2, json!({"events":[job(&id,"read","b")]}))
        .unwrap();
    let alloc = &r["tasks"]["read"][1]["allocation"];
    assert_eq!(alloc["target"]["model"], "backup");
    assert_eq!(alloc["fallback"], true);
    let mut fault = reject("b", "quota");
    fault["failure"]["retry_after_secs"] = json!(600);
    f.update(3, json!({"events":[fault]})).unwrap();
    assert_eq!(f.resume("v1")["actions"]["read"], "retry_exhausted");
    assert_eq!(f.brief("v1")["tasks"]["read"]["action"], "retry_exhausted");
    assert!(
        f.update(4, json!({"events":[job(&id,"read","c")]}))
            .unwrap_err()
            .contains("retry exhausted")
    );
    let r = f
        .update(4, json!({"events":[job(&id,"other","c")]}))
        .unwrap();
    let target = &r["tasks"]["other"][0]["allocation"]["target"];
    assert_eq!(
        *target,
        json!({"providerInstanceId":"codex","model":"astra","options":{"reasoningEffort":"xhigh"}})
    );
    let p = pool(&f);
    assert_eq!(p["cooldowns"].as_array().unwrap().len(), 2);
    assert_eq!(p["active"].as_array().unwrap().len(), 1);
    policy(
        &f,
        json!({"temporary":{"disabledProviders":["codex","antigravity"]}}),
    );
    assert!(
        f.update(5, json!({"events":[job(&id,"disabled","d")]}))
            .unwrap_err()
            .contains("role disabled")
    );
}

#[test]
fn unknown_receipt_keeps_slot_and_writer_retry_requires_inspection() {
    let f = Fixture::new();
    let id = init(&f);
    let mut build = job(&id, "build", "a");
    build["kind"] = json!("build");
    build["route"] = json!({"role":"builder","heavy":true,"exclusive":["blender"]});
    f.update(0, json!({"events":[build]})).unwrap();
    let mut finish = json!({"event":"finish","request":"a","status":"failed","note":"partial"});
    assert!(
        f.update(
            1,
            json!({"events":[{"event":"ack","request":"a","host":"host-a"},finish]})
        )
        .is_err()
    );
    finish["failure"] = json!({"kind":"task"});
    assert!(f.update(1, json!({"events":[finish]})).is_err());
    assert_eq!(pool(&f)["active"].as_array().unwrap().len(), 1);
    let mut capture = job(&id, "scene", "scene-1");
    capture["route"]["exclusive"] = json!(["blender"]);
    assert!(
        f.update(1, json!({"events":[capture]}))
            .unwrap_err()
            .contains("exclusive resource busy")
    );
    f.update(
        1,
        json!({"events":[{"event":"ack","request":"a","host":"host-a"},finish]}),
    )
    .unwrap();
    assert_eq!(pool(&f)["active"], json!([]));
    build["request"] = json!("b");
    assert!(
        f.update(2, json!({"events":[build]}))
            .unwrap_err()
            .contains("inspect changes")
    );
    build["route"] = json!({"role":"builder","inspection":"diff reviewed"});
    f.update(2, json!({"events":[capture]})).unwrap();
    assert!(
        f.update(3, json!({"events":[build]}))
            .unwrap_err()
            .contains("exclusive resource busy")
    );
    f.update(3, json!({"events":[reject("scene-1","task")]}))
        .unwrap();
    f.update(4, json!({"events":[build]})).unwrap();
    assert_eq!(pool(&f)["active"][0]["heavy"], true);
}

#[test]
fn capacity_is_atomic_for_a_wave_and_for_concurrent_worktrees() {
    let f = Fixture::new();
    let id = init(&f);
    fs::write(
        f.dir.path().join(".t3/agent-teams/runtime.json"),
        r#"{"global":1}"#,
    )
    .unwrap();
    assert!(
        f.update(0, json!({"events":[job(&id,"one","1"),job(&id,"two","2")]}))
            .unwrap_err()
            .contains("global capacity")
    );
    assert_eq!(pool(&f)["active"], json!([]));
    f.git(&["worktree", "add", "-q", "--detach", "../linked", "HEAD"]);
    let other = f
        .cli(&["init", "--runtime", "--repo", "../linked"], Value::Null)
        .unwrap()["baseline"]["id"]
        .clone();
    thread::scope(|s| {
        let a = s.spawn(|| f.update(0, json!({"events":[job(&id,"one","1")]})));
        let b = s.spawn(|| {
            f.cli(
                &[
                    "checkpoint",
                    "--repo",
                    "../linked",
                    "--revision",
                    "0",
                    "--spec",
                    "v1",
                ],
                json!({"events":[job(&other,"two","2")]}),
            )
        });
        let (a, b) = (a.join().unwrap(), b.join().unwrap());
        assert_ne!(a.is_ok(), b.is_ok(), "{a:?} {b:?}");
        let error = a.err().or(b.err()).unwrap();
        assert!(
            error.contains("capacity") || error.contains("busy"),
            "{error}"
        );
    });
    assert_eq!(pool(&f)["active"].as_array().unwrap().len(), 1);
}

#[test]
fn contract_visual_role_and_astra_only_policy() {
    let f = Fixture::new();
    let c = json!({"spec":"v1","tier":"S","lead_family":"gpt","tasks":[{"name":"visual","role":"visual"}],
        "gates":[{"name":"diff","argv":["git","diff","--check"]}]});
    let id = f.cli(&["init", "--contract", "--runtime"], c).unwrap()["baseline"]["id"].clone();
    f.cli(
        &[
            "verify",
            "--revision",
            "0",
            "--spec",
            "v1",
            "--gate",
            "diff",
            "--",
            "git",
            "diff",
            "--check",
        ],
        Value::Null,
    )
    .unwrap();
    let mut request = job(&id, "visual", "image");
    request["kind"] = json!("review");
    assert!(f.update(2, json!({"events":[request]})).is_err());
    request["route"]["role"] = json!("visual_reviewer");
    let r = f
        .update(2, json!({"astra_only":true,"events":[request]}))
        .unwrap();
    assert!(
        f.update(
            3,
            json!({"events":[{"event":"ack","request":"image","host":"local-image"}]})
        )
        .is_err()
    );
    assert_eq!(
        r["tasks"]["visual"][0]["allocation"]["target"]["model"],
        "gpt-6.3-astra"
    );
    assert_eq!(pool(&f)["active"][0]["visual"], true);
    f.update(3, json!({"events":[reject("image","rate_limit")]}))
        .unwrap();
    request["request"] = json!("image2");
    assert!(
        f.update(4, json!({"astra_only":true,"events":[request]}))
            .unwrap_err()
            .contains("cooling")
    );
}
