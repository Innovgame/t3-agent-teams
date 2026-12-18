use super::Fixture;
use serde_json::{Value, json};
use std::fs;

fn note() -> Value {
    json!({"id":"worker","category":"wasm-native","kind":"constraint","text":"private knowledge",
        "sources":["sample",".gitignore"]})
}

fn dispatch(id: &Value, req: &str) -> Value {
    json!({"event":"dispatch","request":req,"task":"research","kind":"research","wave":"w","snapshot":id,
        "route":{"role":"researcher","category":"graphics-3d"}})
}

#[test]
fn category_guidance_is_role_scoped_and_never_grants_tools() {
    let f = Fixture::new();
    let guide =
        |role: &str, cat: &str| f.cli(&["guide", "--role", role, "--category", cat], Value::Null);
    assert_eq!(
        guide("designer", "frontend").unwrap()["skills"],
        json!(["design-taste-frontend", "ui-ux-pro-max"])
    );
    assert_eq!(guide("builder", "frontend").unwrap()["skills"], json!([]));
    assert_eq!(
        guide("global_reviewer", "frontend").unwrap()["skills"],
        json!([])
    );
    assert!(guide("designer", "unknown").is_err());
    assert!(guide("unknown", "architecture").is_err());
    for cat in [
        "architecture",
        "concurrency",
        "quick",
        "visual-review",
        "wasm-native",
        "graphics-3d",
    ] {
        assert!(
            !guide("builder", cat).unwrap()["checks"]
                .as_array()
                .unwrap()
                .is_empty()
        );
    }
    let id = f.cli(&["init", "--runtime"], Value::Null).unwrap()["baseline"]["id"].clone();
    fs::write(
        f.dir.path().join("routing.json"),
        r#"{"temporary":{"profile":"astra-only"}}"#,
    )
    .unwrap();
    let mut event = dispatch(&id, "request-a");
    let r = f.update(0, json!({"events":[event]})).unwrap();
    assert_eq!(
        r["guidance"]["request-a"]["mcp"],
        json!(["threejsresources"])
    );
    assert_eq!(
        r["tasks"]["research"][0]["allocation"]["target"]["model"],
        "gpt-6.3-astra"
    );
    assert_eq!(r["guidance"], f.resume("v1")["guidance"]);
    let brief = f.brief("v1");
    assert_eq!(brief["runtime"], true);
    assert!(brief.get("guidance").is_none());
    assert!(!brief.to_string().contains("allocation"));
    assert_eq!(brief["tasks"]["research"]["action"], "reconcile_host");
    assert_eq!(
        f.cli(&["runtime"], Value::Null).unwrap()["active"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    f.update(
        1,
        json!({"events":[{"event":"finish","request":"request-a","status":"failed","note":"failed",
        "failure":{"kind":"task","rejected":"not started"}}]}),
    )
    .unwrap();
    event["route"].as_object_mut().unwrap().remove("category");
    event["request"] = json!("request-b");
    let retry = f.update(2, json!({"events":[event]})).unwrap();
    assert_eq!(retry["guidance"]["request-b"], r["guidance"]["request-a"]);
    let stats = f.cli(&["metrics"], Value::Null).unwrap();
    assert_eq!(stats["categories"]["graphics-3d"]["attempts"], 2);
    assert_eq!(stats["total"]["retries"], 1);
    assert_eq!(stats["failures"]["task"], 1);
    assert_eq!(stats["models"]["codex"]["gpt-6.3-astra"]["pending"], 1);
}

#[test]
fn shared_across_linked_worktrees_but_only_for_matching_files() {
    let f = Fixture::new();
    let before = f.snapshot();
    let recall = |role: &str, root: &str| {
        f.cli(
            &["knowledge", "recall", "--repo", root, "--role", role],
            Value::Null,
        )
    };
    assert_eq!(recall("builder", ".").unwrap()["revision"], 0);
    assert_eq!(
        f.cli(&["knowledge", "put", "--revision", "0"], note())
            .unwrap()["revision"],
        1
    );
    assert_eq!(f.snapshot(), before);
    assert!(
        f.cli(&["knowledge", "put", "--revision", "0"], note())
            .is_err()
    );
    f.git(&["worktree", "add", "-q", "--detach", "../linked", "HEAD"]);
    assert_eq!(
        recall("researcher", "../linked").unwrap()["current"][0],
        note()
    );
    assert_eq!(
        f.cli(
            &[
                "knowledge",
                "recall",
                "--role",
                "builder",
                "--category",
                "quick"
            ],
            Value::Null
        )
        .unwrap()["current"],
        json!([])
    );
    for role in [
        "logic_reviewer",
        "global_reviewer",
        "visual_reviewer",
        "review",
        "unknown",
    ] {
        assert!(recall(role, ".").is_err());
    }
    f.write("sample", "different");
    let stale = recall("builder", ".").unwrap();
    assert_eq!(stale["stale"], json!(["worker"]));
    assert!(!stale.to_string().contains("private knowledge"));
    assert_eq!(
        recall("designer", "../linked").unwrap()["current"][0],
        note()
    );
    f.git(&["init", "-q", "../isolated"]);
    assert_eq!(
        recall("builder", "../isolated").unwrap()["current"],
        json!([])
    );
    assert!(
        f.cli(
            &["knowledge", "remove", "--id", "worker", "--revision", "0"],
            Value::Null
        )
        .is_err()
    );
    assert_eq!(
        f.cli(
            &["knowledge", "remove", "--id", "worker", "--revision", "1"],
            Value::Null
        )
        .unwrap()["revision"],
        2
    );
    assert_eq!(
        recall("orchestrator", "../linked").unwrap()["current"],
        json!([])
    );
}

#[test]
fn filtered_recall_intersects_selectors_and_rechecks_all_sources() {
    let f = Fixture::new();
    let put = |rev: &str, id: &str, sources: Value, category: &str| {
        let entry = json!({"id":id, "category":category, "kind":"discovery",
            "text":format!("private {id}"), "sources":sources});
        f.cli(&["knowledge", "put", "--revision", rev], entry)
            .unwrap();
    };
    put("0", "verify.old", json!(["sample"]), "quick");
    f.write("sample", "current");
    put("1", "verify.current", json!(["sample"]), "quick");
    put("2", "verify.both", json!(["sample", ".gitignore"]), "quick");
    put("3", "verify.other", json!(["sample"]), "architecture");
    put("4", "decision.local", json!(["sample"]), "quick");
    put("5", "verify.ignore", json!([".gitignore"]), "quick");

    let all = f
        .cli(&["knowledge", "recall", "--role", "builder"], Value::Null)
        .unwrap();
    assert_eq!(all["current"].as_array().unwrap().len(), 5);
    assert_eq!(all["stale"], json!(["verify.old"]));
    let recall = |paths: &[&str]| {
        let mut args = vec![
            "knowledge",
            "recall",
            "--role",
            "orchestrator",
            "--id-prefix",
            "verify.",
            "--category",
            "quick",
        ];
        for path in paths {
            args.extend(["--source", path]);
        }
        f.cli(&args, Value::Null).unwrap()
    };
    let ids = |book: Value| {
        book["current"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["id"].clone())
            .collect::<Vec<_>>()
    };
    let empty = json!({"revision":6, "current":[], "stale":[]});
    assert_eq!(recall(&[]), recall(&["sample", ".gitignore"]));
    assert_eq!(recall(&["sample", "sample"]), recall(&["sample"]));
    assert_eq!(recall(&["sam"]), empty);
    assert_eq!(recall(&["Sample"]), empty);
    assert_eq!(
        ids(recall(&["sample"])),
        vec!["verify.both", "verify.current"]
    );
    assert_eq!(
        ids(recall(&["sample", ".gitignore"])),
        vec!["verify.both", "verify.current", "verify.ignore"]
    );
    assert_eq!(recall(&[".gitignore"])["stale"], json!([]));
    assert_eq!(recall(&["sample"])["stale"], json!(["verify.old"]));

    f.write(".gitignore", "changed");
    let stale = recall(&["sample"]);
    assert_eq!(stale["stale"], json!(["verify.both", "verify.old"]));
    assert!(!stale.to_string().contains("private verify.both"));
    assert_eq!(ids(stale), vec!["verify.current"]);
    f.write(".gitignore", "ignored\n");
    assert_eq!(recall(&[".gitignore"])["stale"], json!([]));
    f.git(&["rm", "--cached", "-q", ".gitignore"]);
    assert_eq!(
        recall(&[".gitignore"]),
        json!({"revision":6, "current":[],
        "stale":["verify.both","verify.ignore"]})
    );
    fs::remove_file(f.root.join("sample")).unwrap();
    assert_eq!(
        recall(&["sample"])["stale"],
        json!(["verify.both", "verify.current", "verify.old"])
    );
}

#[test]
fn recall_filters_validate_before_returning_an_empty_result() {
    let f = Fixture::new();
    let query = |role: &str, flag: &str, arg: &str| {
        f.cli(
            &["knowledge", "recall", "--role", role, flag, arg],
            Value::Null,
        )
    };
    for (flag, arg) in [
        ("--source", "../bad"),
        ("--source", "a\\b"),
        ("--source", ""),
        ("--id-prefix", ""),
        ("--id-prefix", "verify/*"),
    ] {
        assert!(query("builder", flag, arg).is_err(), "{flag} {arg}");
    }
    assert!(
        query("logic_reviewer", "--id-prefix", "missing")
            .unwrap_err()
            .contains("knowledge unavailable for this role")
    );
    assert_eq!(
        query("builder", "--id-prefix", "verify.").unwrap(),
        json!({"revision":0,"current":[],"stale":[]})
    );
}

#[test]
fn invalid_evidence_rejected_and_private_content_absent_from_other_commands() {
    let f = Fixture::new();
    f.write("untracked", "extra");
    for files in [
        json!([]),
        json!(["."]),
        json!(["../path"]),
        json!(["sample", "sample"]),
        json!(["untracked"]),
        json!([".git/config"]),
    ] {
        let mut data = note();
        data["sources"] = files;
        assert!(
            f.cli(&["knowledge", "put", "--revision", "0"], data)
                .is_err()
        );
    }
    f.cli(&["knowledge", "put", "--revision", "0"], note())
        .unwrap();
    f.init();
    assert!(!f.resume("v1").to_string().contains("private knowledge"));
    assert!(
        !f.cli(&["metrics"], Value::Null)
            .unwrap()
            .to_string()
            .contains("private knowledge")
    );
    fs::remove_file(f.root.join("sample")).unwrap();
    assert!(
        f.cli(&["knowledge", "put", "--revision", "1"], note())
            .is_err()
    );
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(".gitignore", f.root.join("sample")).unwrap();
        assert!(
            f.cli(&["knowledge", "put", "--revision", "1"], note())
                .is_err()
        );
    }
}

#[test]
fn legacy_metrics_require_an_identifiable_origin() {
    let f = Fixture::new();
    f.git(&["clone", "-q", ".", "../older"]);
    f.init();
    let repo = agent_teams_core::Repo::open(&f.root).unwrap();
    let dir = f.dir.path().join(".t3/agent-teams/runs").join(repo.key());
    let marker = fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .find(|p| p.extension().unwrap() == "instance")
        .unwrap();
    let lock = marker.with_extension("lock");
    fs::remove_file(marker).unwrap();
    // A real pre-0.4 record is still recoverable, but has no reliable metric ownership.
    assert_eq!(f.resume("v1")["state"]["revision"], 0);
    fs::rename(&f.root, f.dir.path().join("previous")).unwrap();
    fs::rename(f.dir.path().join("older"), &f.root).unwrap();
    let stats = f.cli(&["metrics"], Value::Null).unwrap();
    assert_eq!(stats["runs"], 0);
    fs::remove_file(lock).unwrap();
    assert!(f.cli(&["init"], Value::Null).is_err());
    let stats = f.cli(&["metrics"], Value::Null).unwrap();
    assert_eq!(stats["runs"], 0);
    assert_eq!(stats["skipped"], 1);
}

#[test]
fn replaced_linked_worktree_rejects_previous_metrics_and_baseline() {
    let f = Fixture::new();
    f.git(&["worktree", "add", "-q", "--detach", "../linked", "HEAD"]);
    let review = f
        .cli(
            &["snapshot", "--repo", "../linked", "--review"],
            Value::Null,
        )
        .unwrap();
    let saved = f.dir.path().join("review.json");
    fs::write(&saved, review.to_string()).unwrap();
    f.cli(&["init", "--repo", "../linked"], Value::Null)
        .unwrap();
    let old = f
        .cli(&["metrics", "--repo", "../linked"], Value::Null)
        .unwrap();
    assert_eq!(old["runs"], 1);
    let baseline = f.dir.path().join("linked-baseline.json");
    fs::write(&baseline, old.to_string()).unwrap();
    // Keep old directories alive to exercise a new identity at exactly the same paths.
    fs::rename(f.dir.path().join("linked"), f.dir.path().join("retired")).unwrap();
    fs::rename(
        f.root.join(".git/worktrees/linked"),
        f.dir.path().join("retired-admin"),
    )
    .unwrap();
    f.git(&["worktree", "add", "-q", "--detach", "../linked", "HEAD"]);
    assert!(
        f.cli(
            &[
                "snapshot",
                "--repo",
                "../linked",
                "--since-review",
                saved.to_str().unwrap(),
                "--reviewed-id",
                review["snapshot"]["id"].as_str().unwrap()
            ],
            Value::Null
        )
        .unwrap_err()
        .contains("worktree instance")
    );
    assert_eq!(
        f.cli(&["metrics", "--repo", "../linked"], Value::Null)
            .unwrap()["runs"],
        0
    );
    assert!(
        f.cli(
            &[
                "metrics",
                "--repo",
                "../linked",
                "--baseline",
                baseline.to_str().unwrap()
            ],
            Value::Null
        )
        .unwrap_err()
        .contains("incompatible metrics scope")
    );
}

#[test]
fn replacing_repository_does_not_reuse_the_previous_book() {
    let f = Fixture::new();
    f.init();
    let baseline = f.dir.path().join("old-metrics.json");
    fs::write(
        &baseline,
        f.cli(&["metrics"], Value::Null).unwrap().to_string(),
    )
    .unwrap();
    f.cli(&["knowledge", "put", "--revision", "0"], note())
        .unwrap();
    let old = f.dir.path().join("previous");
    fs::rename(&f.root, &old).unwrap();
    fs::create_dir(&f.root).unwrap();
    f.git(&["clone", "-q", "../previous", "."]);
    let result = f
        .cli(&["knowledge", "recall", "--role", "builder"], Value::Null)
        .unwrap();
    assert_eq!(result["current"], json!([]));
    assert_eq!(f.cli(&["metrics"], Value::Null).unwrap()["runs"], 0);
    assert!(
        f.cli(
            &["metrics", "--baseline", baseline.to_str().unwrap()],
            Value::Null
        )
        .unwrap_err()
        .contains("incompatible metrics scope")
    );
}

#[test]
fn managed_run_wins_and_unrelated_duplicates_do_not_pollute_thread_counts() {
    let f = Fixture::new();
    let id = f.cli(&["init", "--runtime"], Value::Null).unwrap()["baseline"]["id"].clone();
    f.update(0, json!({"events":[dispatch(&id,"request")]}))
        .unwrap();
    let repo = agent_teams_core::Repo::open(&f.root).unwrap();
    let dir = f.dir.path().join(".t3/agent-teams/runs").join(repo.key());
    let path = fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .find(|p| p.extension().unwrap() == "json")
        .unwrap();
    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    data["version"] = json!(1);
    data["tasks"] = json!({});
    fs::write(
        path.with_extension("").with_extension("json"),
        data.to_string(),
    )
    .unwrap();
    let stats = f.cli(&["metrics"], Value::Null).unwrap();
    assert_eq!(stats["skipped"], 1);
    assert_eq!(stats["total"]["pending"], 1);
    assert_eq!(
        f.cli(&["metrics", "--thread", "unrelated"], Value::Null)
            .unwrap()["skipped"],
        0
    );
}

#[test]
fn stable_metrics_compare_scoped_history_and_skip_broken_runs() {
    let f = Fixture::new();
    let id = f.init();
    let metrics = || f.cli(&["metrics"], Value::Null).unwrap();
    let base = metrics();
    assert_eq!(base["runs"], 1);
    let file = f.dir.path().join("baseline.json");
    fs::write(&file, base.to_string()).unwrap();
    let job = |req: &str| json!({"event":"dispatch","task":"read","wave":"w","kind":"research","request":req,"snapshot":id});
    let finish = |req: &str| json!({"event":"finish","request":req,"status":"completed","note":"private result"});
    f.update(
        0,
        json!({"events":[job("one"),finish("one"),job("two"),finish("two")]}),
    )
    .unwrap();
    let repo = agent_teams_core::Repo::open(&f.root).unwrap();
    let dir = f.dir.path().join(".t3/agent-teams/runs").join(repo.key());
    fs::write(dir.join("bad.json"), "{").unwrap();
    let other = agent_teams_core::Store::open(&repo, f.dir.path(), "other".into(), "second".into())
        .unwrap();
    let contract = json!({"spec":"v1","tier":"S","lead_family":"gpt","tasks":[{"name":"check","role":"check"}],"gates":[{"name":"version","argv":["git","--version"]}]});
    other
        .start(Some(serde_json::from_value(contract).unwrap()))
        .unwrap();
    let verified = f
        .command(env!("CARGO_BIN_EXE_agent-teams"))
        .args([
            "verify",
            "--thread",
            "other",
            "--run",
            "second",
            "--spec",
            "v1",
            "--revision",
            "0",
            "--gate",
            "version",
            "--",
            "git",
            "--version",
        ])
        .output()
        .unwrap();
    assert!(
        verified.status.success(),
        "{}",
        String::from_utf8_lossy(&verified.stderr)
    );
    let current = metrics();
    assert_eq!(current, metrics());
    assert_eq!(current["runs"], 2);
    assert_eq!(current["gates"]["passed"], 1);
    assert_eq!(current["skipped"], 1);
    assert_eq!(current["categories"]["unknown"]["completed"], 2);
    assert_eq!(current["total"]["retries"], 0);
    assert!(!current.to_string().contains("private result"));
    let delta = f
        .cli(
            &["metrics", "--baseline", file.to_str().unwrap()],
            Value::Null,
        )
        .unwrap();
    assert_eq!(delta["delta"]["completed"], 2);
    assert_eq!(delta["delta"]["runs"], 1);
    let mut broken = base.clone();
    broken["total"]["completed"] = json!(7);
    fs::write(&file, broken.to_string()).unwrap();
    assert!(
        f.cli(
            &["metrics", "--baseline", file.to_str().unwrap()],
            Value::Null
        )
        .unwrap_err()
        .contains("inconsistent metrics")
    );
    fs::write(&file, base.to_string()).unwrap();
    assert!(
        f.cli(
            &[
                "metrics",
                "--thread",
                "other",
                "--baseline",
                file.to_str().unwrap()
            ],
            Value::Null
        )
        .unwrap_err()
        .contains("incompatible metrics scope")
    );
}
