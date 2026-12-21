//! New Task's starting branch in the project folder: switched only on an
//! explicit pick, only when clean, idle and still where New Task saw it, and
//! never alongside other work starting in the same folder.

use std::collections::HashMap;
use std::time::Duration;

use serde_json::json;

use super::checkout::{branch, publish_and_branch};
use super::*;
use crate::daemon::pull_status::{Listed, PullTarget, PullWatch};

const QUIET_AGENT: &str = concat!(
    "node ",
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/mock-acp-agent-noedit.mjs"
);

async fn call(
    daemon: &DaemonHandle,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let method = serde_json::from_value(serde_json::json!({ "method": method, "params": params }))
        .expect("a known method");
    crate::daemon::server::dispatch_detached(daemon, method)
        .await
        .map_err(|e| e.message)
}

fn create(to: serde_json::Value, from: &str) -> serde_json::Value {
    serde_json::json!({
        "project": "demo", "prompt": "Start here", "agent": QUIET_AGENT,
        "start": false, "checkout_branch": { "from": from, "to": to },
    })
}

#[track_caller]
fn refused<T: std::fmt::Debug>(result: Result<T, String>, expected: &str) {
    match result {
        Err(message) => assert!(message.contains(expected), "{message:?} lacks {expected:?}"),
        Ok(value) => panic!("expected a refusal containing {expected:?}, got {value:?}"),
    }
}

fn head(work: &Path, rev: &str) -> String {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(work)
        .args(["rev-parse", rev])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

async fn switched_repo() -> Repo {
    let repo = factory_repo("name: Unused\n").await;
    publish_and_branch(&repo).await;
    repo
}

#[tokio::test]
async fn a_fresh_start_gets_its_own_branch_from_origin_and_no_inherited_pull_request() {
    let repo = switched_repo().await;
    let daemon = Daemon::spawn(repo.projects.clone(), None);

    let created = call(
        &daemon,
        "task.create",
        create(json!({ "kind": "fresh" }), "feature/mine"),
    )
    .await
    .unwrap();
    let id = created["taskId"].as_str().unwrap();

    let own = format!("warpforge/task/{id}");
    assert_eq!(branch(&repo.work), own);
    assert_eq!(head(&repo.work, "HEAD"), head(&repo.work, "origin/main"));
    let task = find_task(&daemon, id).await.unwrap();
    assert_eq!(task.base_branch.as_deref(), Some("main"));
    assert_eq!(task.keepers.and_then(|k| k.branch), Some(own.clone()));
    let paths = HashMap::from([("demo".to_string(), repo.work.to_string_lossy().into_owned())]);
    let targets = crate::daemon::pull_status::targets(&daemon.tasks().await, &paths);
    assert_eq!(targets[id].head.as_deref(), Some(own.as_str()));
}

#[tokio::test]
async fn an_existing_branch_is_switched_to_only_from_a_clean_folder_where_new_task_saw_it() {
    let repo = switched_repo().await;
    let daemon = Daemon::spawn(repo.projects.clone(), None);
    let to_main = json!({ "kind": "existing", "branch": "main" });

    std::fs::write(repo.work.join("scratch.txt"), "wip\n").unwrap();
    let dirty = call(
        &daemon,
        "task.create",
        create(to_main.clone(), "feature/mine"),
    )
    .await;
    refused(dirty, "uncommitted changes");
    std::fs::remove_file(repo.work.join("scratch.txt")).unwrap();

    let stale = call(&daemon, "task.create", create(to_main.clone(), "main")).await;
    refused(stale, "on feature/mine now, not main");
    for name in ["HEAD~1", "-main", "nope"] {
        let to = json!({ "kind": "existing", "branch": name });
        let result = call(&daemon, "task.create", create(to, "feature/mine")).await;
        refused(result, &format!("no local branch named '{name}'"));
    }
    let worktree = json!({ "project": "demo", "prompt": "x", "agent": QUIET_AGENT,
        "worktree": true, "checkout_branch": { "from": "feature/mine", "to": to_main } });
    refused(
        call(&daemon, "task.create", worktree).await,
        "only to an agent task",
    );
    assert_eq!(branch(&repo.work), "feature/mine");
    assert!(daemon.tasks().await.is_empty());

    let created = call(&daemon, "task.create", create(to_main, "feature/mine"))
        .await
        .unwrap();
    assert_eq!(branch(&repo.work), "main");
    let task = find_task(&daemon, created["taskId"].as_str().unwrap())
        .await
        .unwrap();
    assert_eq!(task.base_branch, None);
}

#[tokio::test]
async fn nothing_begins_in_the_folder_while_it_switches() {
    let repo = switched_repo().await;
    let daemon = Daemon::spawn(repo.projects.clone(), None);
    let reserve = || {
        ask(&daemon, |reply| RunnerCommand::FolderReserve {
            project: "demo".into(),
            reply,
        })
    };
    let idle = daemon
        .create_task(
            "demo",
            "Earlier",
            QUIET_AGENT,
            vec![],
            false,
            false,
            None,
            vec![],
            None,
            HashMap::new(),
            None,
        )
        .await;
    while find_task(&daemon, &idle)
        .await
        .unwrap()
        .session_id
        .is_none()
    {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    while find_task(&daemon, &idle).await.unwrap().status == TaskStatus::Running {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    reserve().await.unwrap();
    refused(reserve().await, "another new task");
    let prompt = daemon.session_prompt(&idle, "More", vec![]).await;
    refused(prompt, "switching to another branch");
    let workflow =
        json!({ "project": "demo", "prompt": "x", "agent": QUIET_AGENT, "workflow": "test" });
    refused(
        call(&daemon, "task.create", workflow).await,
        "switching to another branch",
    );
    let held = daemon
        .create_task(
            "demo",
            "Later",
            QUIET_AGENT,
            vec![],
            false,
            false,
            None,
            vec![],
            None,
            HashMap::new(),
            None,
        )
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(find_task(&daemon, &held)
        .await
        .unwrap()
        .session_id
        .is_none());

    daemon
        .send(Command::Runner(RunnerCommand::FolderRelease {
            project: "demo".into(),
        }))
        .await;
    tokio::time::timeout(Duration::from_secs(20), async {
        while find_task(&daemon, &held)
            .await
            .unwrap()
            .session_id
            .is_none()
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the held task starts once the folder is released");
    assert_eq!(branch(&repo.work), "feature/mine");
}

#[tokio::test]
async fn a_branch_with_a_merged_pull_request_is_reported() {
    let repo = switched_repo().await;
    let daemon = Daemon::spawn(repo.projects.clone(), None);
    let fetch: crate::daemon::pull_status::Fetcher = Arc::new(|target: PullTarget| {
        Box::pin(async move {
            Ok(
                (target.head.as_deref() == Some("feature/mine")).then(|| Listed {
                    pull: wire::TaskPullRequest {
                        number: 12,
                        title: "Old work".into(),
                        url: "https://github.com/o/r/pull/12".into(),
                        state: wire::TaskPullState::Merged,
                        checks: None,
                        head_oid: None,
                        author: None,
                        failed_checks: Vec::new(),
                        open_comments: Vec::new(),
                    },
                    updated_at: String::new(),
                }),
            )
        })
    });
    let comments: crate::daemon::pull_status::CommentsFetcher =
        Arc::new(|_, _| Box::pin(async { Ok(Vec::new()) }));
    let mut handle = daemon.clone();
    handle.pulls = Arc::new(PullWatch::new(fetch, comments));

    let pull = |branch: &str| {
        call(
            &handle,
            "git.branchPull",
            json!({ "project": "demo", "branch": branch }),
        )
    };
    let merged = pull("feature/mine").await.unwrap();
    assert_eq!(merged["number"], 12);
    assert_eq!(merged["state"], "merged");
    assert!(pull("main").await.unwrap().is_null());
    assert!(pull("other").await.unwrap().is_null());
}
