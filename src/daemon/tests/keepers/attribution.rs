//! A commit in a shared checkout belongs to the session with evidence of
//! making it: a commit call, or a written path the commit changes.

use super::checkout::{
    move_checkout_head, on_branch, switches, turn_began, until_branch, until_head,
};
use super::fixer::{fix_prompts, fix_task, prompts, until, wake};
use super::*;
use crate::daemon::acp::AcpUpdate;

/// The orchestrator's turn starts right after a sub-agent's commit, before any
/// poll sees it: the turn reads HEAD itself, so its end does not take the
/// branch for it.
#[tokio::test]
async fn a_turn_that_began_after_the_commit_does_not_take_it() {
    let mut setup = setup(&[("review", REVIEW)], |wt| {
        let mut late = fix_task("t_b", wt);
        late.worktree = None;
        vec![task("t_a", None), late]
    })
    .await;
    on_branch(&setup, Some("feat/x"));
    commit(&setup, "t_a").await;
    until_branch(&setup, "t_a", Some("feat/x")).await;
    // A finishing check polls again; let it finish so no poll sees the new
    // HEAD before t_b's turn starts.
    keeper_event(&mut setup, |r| finished(r) && r.task_id == "t_a").await;
    tokio::time::sleep(Duration::from_millis(200)).await;

    move_checkout_head(&setup, "sha2").await;
    setup
        .daemon
        .session_prompt("t_b", "what changed?", Vec::new())
        .await
        .unwrap();
    until("t_b's turn", || prompts(&setup.fix_log).len() == 1).await;
    timeout(Duration::from_secs(10), async {
        loop {
            let task = setup
                .daemon
                .tasks()
                .await
                .into_iter()
                .find(|t| t.id == "t_b");
            if task.is_some_and(|t| t.status != TaskStatus::Running) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("t_b's turn ends");
    for _ in 0..5 {
        setup
            .daemon
            .send(Command::Keepers(KeeperCommand::Poll))
            .await;
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(
        switches(&setup.daemon, "t_b").await.branch,
        None,
        "nor does its end"
    );
    assert_eq!(
        switches(&setup.daemon, "t_a").await.branch.as_deref(),
        Some("feat/x")
    );
    setup.daemon.shutdown().await;
}

/// Running, as a session whose turn just started.
async fn running(setup: &Setup, task_id: &str) {
    setup
        .daemon
        .set_task_status(task_id, TaskStatus::Running)
        .await;
    turn_began(setup, task_id).await;
}

async fn inject(setup: &Setup, task_id: &str, update: AcpUpdate) {
    let inject = Command::InjectAcpUpdate {
        task_id: task_id.into(),
        update,
    };
    setup.daemon.send(inject).await;
}

fn commit_call(id: &str) -> AcpUpdate {
    AcpUpdate::ToolCall {
        id: id.into(),
        title: "`git commit -m 'fix the parser'`".into(),
        status: "in_progress".into(),
        kind: "execute".into(),
        content: None,
    }
}

fn wrote(path: String) -> AcpUpdate {
    AcpUpdate::FileEdit {
        path,
        tool_call_id: "edit-1".into(),
        additions: Some(1),
        deletions: Some(0),
        hunks: Vec::new(),
    }
}

/// `t_a` commits on feat/x through Warpforge and owns it.
async fn owned_by_a(setup: &mut Setup) {
    on_branch(setup, Some("feat/x"));
    commit(setup, "t_a").await;
    keeper_event(setup, |r| finished(r) && r.task_id == "t_a").await;
    until_branch(setup, "t_a", Some("feat/x")).await;
}

async fn poll(setup: &Setup) {
    setup
        .daemon
        .send(Command::Keepers(KeeperCommand::Poll))
        .await;
}

/// An orchestrator mid-turn on the same checkout made no commit call: the
/// commit is not its own, and the owner keeps the branch.
#[tokio::test]
async fn a_session_mid_turn_without_a_commit_call_gets_nothing() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        vec![task("t_a", None), task("t_b", None)]
    })
    .await;
    owned_by_a(&mut setup).await;

    running(&setup, "t_b").await;
    move_checkout_head(&setup, "sha2").await;
    until_head(&setup, "t_a", "sha2").await;
    setup
        .daemon
        .set_task_status("t_b", TaskStatus::Waiting)
        .await;
    for _ in 0..3 {
        poll(&setup).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(switches(&setup.daemon, "t_b").await.branch, None);
    assert_eq!(
        switches(&setup.daemon, "t_a").await.branch.as_deref(),
        Some("feat/x")
    );
    setup.daemon.shutdown().await;
}

/// The session that ran `git commit` while HEAD moved is the committer, and
/// the findings on that HEAD are its own.
#[tokio::test]
async fn a_session_that_ran_git_commit_gets_the_findings() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        vec![task("t_a", None), task("t_b", None)]
    })
    .await;
    owned_by_a(&mut setup).await;

    running(&setup, "t_b").await;
    inject(&setup, "t_b", commit_call("call-1")).await;
    move_checkout_head(&setup, "sha2").await;
    poll(&setup).await;
    until_branch(&setup, "t_b", Some("feat/x")).await;
    until_branch(&setup, "t_a", None).await;

    setup
        .daemon
        .set_task_status("t_b", TaskStatus::Waiting)
        .await;
    commit(&setup, "t_b").await;
    let (run, _) = keeper_event(&mut setup, |r| finished(r) && r.head_sha == "sha2").await;
    assert_eq!(run.task_id, "t_b", "the committer's findings go to it");
    setup.daemon.shutdown().await;
}

/// Without a commit call, a session whose written files the new commit
/// changes is its author; writes elsewhere are no evidence.
#[tokio::test]
async fn a_written_path_the_commit_changes_counts() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        vec![task("t_a", None), task("t_b", None)]
    })
    .await;
    owned_by_a(&mut setup).await;
    let root = setup.projects[0].path.clone();
    setup
        .script
        .lock()
        .unwrap()
        .committed_paths
        .insert(root.clone(), vec!["src/lib.rs".into()]);

    running(&setup, "t_b").await;
    inject(&setup, "t_b", wrote(format!("{root}/docs/notes.md"))).await;
    move_checkout_head(&setup, "sha2").await;
    until_head(&setup, "t_a", "sha2").await;
    assert_eq!(switches(&setup.daemon, "t_b").await.branch, None);

    inject(&setup, "t_b", wrote(format!("{root}/src/lib.rs"))).await;
    move_checkout_head(&setup, "sha3").await;
    poll(&setup).await;
    until_branch(&setup, "t_b", Some("feat/x")).await;
    until_branch(&setup, "t_a", None).await;
    setup.daemon.shutdown().await;
}

/// Two sessions mid-turn both ran a commit: the latest commit call wins,
/// whatever the order of their ids.
#[tokio::test]
async fn the_latest_commit_call_wins_between_two_sessions() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        vec![task("t_a", None), task("t_b", None), task("t_c", None)]
    })
    .await;
    owned_by_a(&mut setup).await;

    running(&setup, "t_b").await;
    running(&setup, "t_c").await;
    inject(&setup, "t_c", commit_call("call-c")).await;
    inject(&setup, "t_b", commit_call("call-b")).await;
    move_checkout_head(&setup, "sha2").await;
    poll(&setup).await;
    until_branch(&setup, "t_b", Some("feat/x")).await;
    assert_eq!(switches(&setup.daemon, "t_c").await.branch, None);
    assert_eq!(switches(&setup.daemon, "t_a").await.branch, None);
    setup.daemon.shutdown().await;
}

/// A commit no session made is the owner's: its findings show on the task
/// that owns the branch, and no fix prompt goes into any session.
#[tokio::test]
async fn a_commit_nobody_made_sends_no_fix() {
    let mut setup = setup(&[("review", REVIEW)], |wt| {
        let mut owner = fix_task("t_a", wt);
        owner.worktree = None;
        vec![owner]
    })
    .await;
    std::fs::write(&setup.replies, APPROVE).unwrap();
    owned_by_a(&mut setup).await;

    std::fs::write(&setup.replies, FINDING).unwrap();
    move_checkout_head(&setup, "sha2").await;
    until_head(&setup, "t_a", "sha2").await;
    wake(&setup, "hello").await;
    let (run, findings) = keeper_event(&mut setup, |r| finished(r) && r.head_sha == "sha2").await;
    assert_eq!(run.task_id, "t_a");
    assert!(!findings.is_empty(), "the findings stay visible");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(fix_prompts(&setup).is_empty(), "no fix into any session");
    setup.daemon.shutdown().await;
}

fn failed_call(id: &str) -> AcpUpdate {
    AcpUpdate::ToolCall {
        id: id.into(),
        title: id.into(),
        status: "failed".into(),
        kind: "execute".into(),
        content: None,
    }
}

/// A commit call that failed is no evidence: the owner keeps the branch.
#[tokio::test]
async fn a_failed_commit_call_is_no_evidence() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        vec![task("t_a", None), task("t_b", None)]
    })
    .await;
    owned_by_a(&mut setup).await;

    running(&setup, "t_b").await;
    inject(&setup, "t_b", commit_call("call-1")).await;
    inject(&setup, "t_b", failed_call("call-1")).await;
    move_checkout_head(&setup, "sha2").await;
    until_head(&setup, "t_a", "sha2").await;
    assert_eq!(switches(&setup.daemon, "t_b").await.branch, None);
    assert_eq!(
        switches(&setup.daemon, "t_a").await.branch.as_deref(),
        Some("feat/x")
    );
    setup.daemon.shutdown().await;
}

/// A commit call outranks a written path the commit changes, even one
/// written after it.
#[tokio::test]
async fn a_commit_call_outranks_a_later_written_path() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        vec![task("t_a", None), task("t_b", None), task("t_c", None)]
    })
    .await;
    owned_by_a(&mut setup).await;
    let root = setup.projects[0].path.clone();
    setup
        .script
        .lock()
        .unwrap()
        .committed_paths
        .insert(root.clone(), vec!["src/lib.rs".into()]);

    running(&setup, "t_b").await;
    running(&setup, "t_c").await;
    inject(&setup, "t_c", commit_call("call-c")).await;
    inject(&setup, "t_b", wrote(format!("{root}/src/lib.rs"))).await;
    move_checkout_head(&setup, "sha2").await;
    poll(&setup).await;
    until_branch(&setup, "t_c", Some("feat/x")).await;
    assert_eq!(switches(&setup.daemon, "t_b").await.branch, None);
    setup.daemon.shutdown().await;
}

/// A HEAD that does not descend from the last one, a switch or a reset, gives
/// written paths no weight: it becomes the baseline for the next commit.
#[tokio::test]
async fn a_head_that_does_not_descend_ignores_written_paths() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        vec![task("t_a", None), task("t_b", None)]
    })
    .await;
    owned_by_a(&mut setup).await;
    let root = setup.projects[0].path.clone();
    {
        let mut script = setup.script.lock().unwrap();
        script.diverged.insert(root.clone());
        script
            .committed_paths
            .insert(root.clone(), vec!["src/lib.rs".into()]);
    }

    running(&setup, "t_b").await;
    inject(&setup, "t_b", wrote(format!("{root}/src/lib.rs"))).await;
    move_checkout_head(&setup, "sha2").await;
    until_head(&setup, "t_a", "sha2").await;
    assert_eq!(switches(&setup.daemon, "t_b").await.branch, None);
    assert_eq!(
        switches(&setup.daemon, "t_a").await.branch.as_deref(),
        Some("feat/x")
    );

    setup.script.lock().unwrap().diverged.remove(&root);
    move_checkout_head(&setup, "sha3").await;
    poll(&setup).await;
    until_branch(&setup, "t_b", Some("feat/x")).await;
    setup.daemon.shutdown().await;
}

/// An amend does not descend from the HEAD it replaces, but the session that
/// ran it is still the committer.
#[tokio::test]
async fn an_amend_is_attributed_to_its_commit_call() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        vec![task("t_a", None), task("t_b", None)]
    })
    .await;
    owned_by_a(&mut setup).await;
    let root = setup.projects[0].path.clone();
    setup.script.lock().unwrap().diverged.insert(root);

    running(&setup, "t_b").await;
    let amend = AcpUpdate::ToolCall {
        id: "call-1".into(),
        title: "git commit --amend --no-edit".into(),
        status: "in_progress".into(),
        kind: "execute".into(),
        content: None,
    };
    inject(&setup, "t_b", amend).await;
    move_checkout_head(&setup, "sha2").await;
    poll(&setup).await;
    until_branch(&setup, "t_b", Some("feat/x")).await;
    until_branch(&setup, "t_a", None).await;
    setup.daemon.shutdown().await;
}
