use std::fs;
use std::path::Path;

use serde_json::{json, Value};
use warpforge_protocol::{self as wire, Method};

use super::spaces::{entry, git_init, start, waiting, Home};
use crate::daemon::server::dispatch::dispatch_detached;
use crate::daemon::store::Store;
use crate::daemon::task::Task;
use crate::daemon::{Daemon, DaemonHandle};

async fn call(handle: &DaemonHandle, name: &str, body: Value) -> Result<Value, wire::RpcError> {
    let method: Method = serde_json::from_value(json!({ "method": name, "params": body }))
        .unwrap_or_else(|e| panic!("{name}: {e}"));
    dispatch_detached(handle, method).await
}

async fn task(handle: &DaemonHandle, id: &str) -> Task {
    let tasks = handle.tasks().await;
    tasks.into_iter().find(|task| task.id == id).unwrap()
}

fn git(repo: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

#[tokio::test]
async fn sibling_git_rpcs_are_confined_to_the_snapshot_and_leave_the_task_alone() {
    let home = Home::new().await;
    let primary = entry(home.path(), "primary");
    let backend = entry(home.path(), "backend");
    let outside = entry(home.path(), "outside");
    let root = Path::new(&primary.path);
    let sibling = Path::new(&backend.path);
    for repo in [root, sibling, Path::new(&outside.path)] {
        git_init(repo);
    }
    git(sibling, &["config", "user.name", "Test"]);
    git(sibling, &["config", "user.email", "test@example.com"]);
    git(sibling, &["config", "commit.gpgsign", "false"]);
    fs::create_dir(root.join(".warpforge")).unwrap();
    let config = "name: primary\nlinked: [../backend]\n";
    fs::write(root.join(".warpforge/workspace.yaml"), config).unwrap();
    let projects = vec![primary.clone(), backend.clone(), outside.clone()];
    let db = home.path().join("tasks.db");
    let handle = Daemon::spawn(projects, Some(Store::open_at(&db).unwrap()));
    let id = start(&handle, &home.path().join("agent.log"), true, false).await;
    waiting(&handle, &id).await;
    fs::write(sibling.join("schema.yaml"), "kind: Schema\n").unwrap();
    fs::write(root.join("secret.txt"), "primary only\n").unwrap();

    let body = json!({ "task_id": id, "repo": backend.path });
    let diff = call(&handle, "diff.get", body.clone()).await.unwrap();
    assert_eq!(diff["files"].as_array().unwrap().len(), 1);
    assert_eq!(diff["files"][0]["path"], "schema.yaml");
    assert!(diff["branch"].is_string());

    let elsewhere = json!({ "task_id": id, "repo": outside.path });
    let refused = call(&handle, "diff.get", elsewhere).await.unwrap_err();
    assert_eq!(refused.code, wire::ErrorCode::InvalidRequest);
    let escapes = [
        ("file.contents", "path", json!("../primary/secret.txt")),
        ("git.commit", "files", json!(["../primary/secret.txt"])),
        ("git.add", "paths", json!(["/etc/hosts"])),
    ];
    for (name, key, value) in escapes {
        let mut escaping = body.clone();
        escaping[key] = value;
        escaping["message"] = json!("m");
        let result = call(&handle, name, escaping).await;
        assert!(result.is_err(), "{name} escaped the sibling root");
    }

    let before = task(&handle, &id).await;
    let mut commit = body.clone();
    commit["message"] = json!("sibling schema");
    commit["files"] = json!(["schema.yaml"]);
    call(&handle, "git.commit", commit).await.unwrap();
    let sibling_log = git(sibling, &["log", "--format=%s"]);
    assert!(sibling_log.starts_with("sibling schema\n"));
    assert!(!git(root, &["log", "--format=%s"]).contains("sibling schema"));
    let last = call(&handle, "git.lastCommitMessage", body).await.unwrap();
    assert_eq!(last["message"], "sibling schema");

    assert_eq!(task(&handle, &id).await.updated_at, before.updated_at);
    let state = json!({ "task_id": id });
    let keepers = call(&handle, "keepers.state", state).await.unwrap();
    assert!(keepers["runs"].as_array().unwrap().is_empty());
    handle.shutdown().await;
}
