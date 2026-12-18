use super::Fixture;
use serde_json::{Value, json};
use std::fs;

fn baseline(f: &Fixture) -> Value {
    f.cli(&["snapshot", "--review"], Value::Null).unwrap()
}

fn compare(f: &Fixture, previous: &Value, id: &str) -> Result<Value, String> {
    let path = f.dir.path().join("previous review.json");
    fs::write(&path, format!("\u{feff}{previous}")).unwrap();
    f.cli(
        &[
            "snapshot",
            "--since-review",
            path.to_str().unwrap(),
            "--reviewed-id",
            id,
        ],
        Value::Null,
    )
}

#[test]
fn snapshot_reads_head_once_per_manifest_and_detects_detachment() {
    let f = Fixture::new();
    let trace = f.dir.path().join("git-trace.json");
    let output = f
        .command(env!("CARGO_BIN_EXE_agent-teams"))
        .env("GIT_TRACE2_EVENT", &trace)
        .args(["snapshot", "--review"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{:?}", output.stderr);
    let review: Value = serde_json::from_slice(&output.stdout).unwrap();
    let attached = &review["snapshot"];
    assert_eq!(attached["branch"], "refs/heads/main");
    let head_queries = fs::read_to_string(trace)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|event| {
            event["event"] == "start"
                && event["argv"].as_array().is_some_and(|args| {
                    args.iter().any(|a| a == "rev-parse") && args.iter().any(|a| a == "HEAD")
                })
        })
        .count();
    assert_eq!(head_queries, 2, "one query before and one after hashing");

    f.git(&["checkout", "-q", "--detach"]);
    let detached = f.cli(&["snapshot"], Value::Null).unwrap();
    assert_eq!(detached["head"], attached["head"]);
    assert!(detached["branch"].is_null());
    assert_ne!(detached["id"], attached["id"]);
    assert!(
        compare(&f, &review, attached["id"].as_str().unwrap())
            .unwrap_err()
            .contains("branch")
    );
    f.git(&["checkout", "-q", "--orphan", "unborn"]);
    assert!(f.cli(&["snapshot"], Value::Null).is_err());
}

#[test]
fn review_tracks_net_edits_without_changing_plain_snapshot() {
    let f = Fixture::new();
    f.write("sample", "already reviewed");
    f.write("removed", "private contents");
    f.write("ignored", "ignored");
    let plain = f.cli(&["snapshot"], Value::Null).unwrap();
    let before = baseline(&f);
    assert_eq!(plain.as_object().unwrap().len(), 3);
    assert_eq!(before["snapshot"], plain);
    assert!(!before.to_string().contains("private contents"));
    let id = plain["id"].as_str().unwrap();
    f.write("ignored", "different");
    assert_eq!(
        compare(&f, &before, id).unwrap()["changed_files"],
        json!([])
    );
    f.write("sample", "base");
    fs::rename(f.root.join("removed"), f.root.join("new name")).unwrap();
    f.write("fresh", "added");
    let diff = compare(&f, &before, id).unwrap();
    assert_eq!(diff["before"], id);
    assert_eq!(diff["after"], f.snapshot());
    assert_eq!(
        diff["changed_files"],
        json!(["fresh", "new name", "removed", "sample"])
    );
}

#[test]
fn review_tracks_index_only_and_intent_changes_and_recreated_deletions() {
    let f = Fixture::new();
    f.write("empty", "");
    f.git(&["add", "-N", "empty"]);
    f.write("sample", "edited");
    let before = baseline(&f);
    let id = before["snapshot"]["id"].as_str().unwrap();
    f.git(&["add", "empty", "sample"]);
    assert_eq!(
        compare(&f, &before, id).unwrap()["changed_files"],
        json!(["empty", "sample"])
    );
    f.git(&["rm", "-qf", "sample"]);
    let deleted = baseline(&f);
    f.write("sample", "base");
    let result = compare(&f, &deleted, deleted["snapshot"]["id"].as_str().unwrap()).unwrap();
    assert_eq!(result["changed_files"], json!(["sample"]));
}

#[test]
fn review_distinguishes_tracked_intent_from_staged_empty_modification() {
    let f = Fixture::new();
    f.git(&["rm", "--cached", "-q", "sample"]);
    f.write("sample", "");
    f.git(&["add", "-N", "sample"]);
    let intent = baseline(&f);
    let reviewed = intent["snapshot"]["id"].as_str().unwrap();
    f.git(&["add", "sample"]);
    let diff = compare(&f, &intent, reviewed).unwrap();
    assert_eq!(diff["changed_files"], json!(["sample"]));
    assert_ne!(diff["after"], reviewed);
    let staged = baseline(&f);
    assert_eq!(diff["after"], staged["snapshot"]["id"]);
    assert!(
        compare(&f, &staged, reviewed)
            .unwrap_err()
            .contains("reviewed id")
    );
}

#[test]
fn review_rejects_wrong_round_corruption_and_repository_drift() {
    let f = Fixture::new();
    let before = baseline(&f);
    let id = before["snapshot"]["id"].as_str().unwrap();
    f.write("sample", "different round");
    assert!(
        compare(&f, &baseline(&f), id)
            .unwrap_err()
            .contains("reviewed id")
    );
    let mut broken = before.clone();
    broken["version"] = json!(1);
    assert!(
        compare(&f, &broken, id)
            .unwrap_err()
            .contains("unsupported review snapshot version")
    );
    let mut broken = before.clone();
    broken["files"].as_object_mut().unwrap().remove("sample");
    assert!(compare(&f, &broken, id).unwrap_err().contains("checksum"));
    assert!(
        compare(&Fixture::new(), &before, id)
            .unwrap_err()
            .contains("worktree")
    );
    f.git(&["checkout", "-qb", "other"]);
    assert!(compare(&f, &before, id).unwrap_err().contains("branch"));
    f.git(&["checkout", "-q", "main"]);
    f.git(&["commit", "-qam", "changed"]);
    assert!(compare(&f, &before, id).unwrap_err().contains("HEAD"));
    assert!(
        f.cli(&["snapshot", "--since-review", "missing"], Value::Null)
            .unwrap_err()
            .contains("--reviewed-id")
    );
    assert!(
        f.cli(
            &[
                "snapshot",
                "--review",
                "--since-review",
                "missing",
                "--reviewed-id",
                id
            ],
            Value::Null
        )
        .is_err()
    );
}
