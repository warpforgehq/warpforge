use crate::daemon::actor::transcript::settled_candidate_is_deletable;

#[test]
fn kept_when_dirty_and_worktree_still_exists() {
    assert!(!settled_candidate_is_deletable(3, true, false));
}

#[test]
fn deleted_when_dirty_but_worktree_is_gone() {
    // `files_changed` is a stale count from the task's last run; with no
    // worktree left there is nothing it could still be protecting.
    assert!(settled_candidate_is_deletable(3, false, false));
}

#[test]
fn deleted_when_worktree_exists_but_clean() {
    assert!(settled_candidate_is_deletable(0, true, false));
}

#[test]
fn kept_when_running_or_pending_permission() {
    assert!(!settled_candidate_is_deletable(0, false, true));
}

#[test]
fn deleted_when_no_changes_and_safe() {
    assert!(settled_candidate_is_deletable(0, false, false));
}

#[tokio::test]
async fn cleanup_rechecks_a_worktree_when_a_borrower_started_after_selection() {
    use crate::daemon::actor::{transcript::Cleanup, Command, Daemon};
    use crate::daemon::task::{Task, TaskStatus};
    use crate::daemon::Store;

    let dir = tempfile::tempdir().unwrap();
    let store = Store::open_at(&dir.path().join("tasks.db")).unwrap();
    let mut lead = Task::new("demo", "lead", "mock", vec![]);
    let path = dir.path().join(&lead.id);
    std::fs::create_dir(&path).unwrap();
    lead.worktree = Some(path.to_string_lossy().into_owned());
    lead.status = TaskStatus::Done;
    store.upsert_task(&lead).unwrap();
    let mut child = Task::new("demo", "helper", "mock", vec![]);
    child.parent_task_id = Some(lead.id.clone());
    child.worktree = lead.worktree.clone();
    child.status = TaskStatus::Waiting;
    store.upsert_task(&child).unwrap();
    let (id, _) = store
        .find_expired_closed_tasks(i64::MAX)
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(id, lead.id);

    let daemon = Daemon::spawn(vec![], Some(store));
    daemon.set_task_status(&child.id, TaskStatus::Running).await;
    let (reply, result) = tokio::sync::oneshot::channel();
    daemon
        .cmd_tx
        .send(Command::Cleanup(Cleanup::Candidate { id, reply }))
        .await
        .unwrap();
    assert!(result.await.unwrap().is_err());
    assert_eq!(daemon.tasks().await.len(), 2);
    assert!(path.is_dir());
    daemon.shutdown().await;
}
