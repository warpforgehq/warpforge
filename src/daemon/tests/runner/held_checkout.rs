//! Recovery belongs to the lease even when the follow-up session disappears.
use super::*;

const REASON: &str = "The checkout has uncommitted changes.";

fn interrupted_follow_up(dir: &Path, fixture: &str) -> (DaemonHandle, String) {
    let store = Store::open_at(&dir.join("warpforge.db")).unwrap();
    let agent = format!(
        "node {}/tests/fixtures/{fixture} {}",
        env!("CARGO_MANIFEST_DIR"),
        dir.join("agent.log").display()
    );
    let mut task = Task::new("demo", "fix it", &agent, vec![]);
    task.attach_session("gone-session".into());
    task.config_options.push(wire::ConfigOption {
        id: "model".into(),
        name: "Model".into(),
        category: Some("model".into()),
        current_value: "first".into(),
        options: vec![],
    });
    store.upsert_task(&task).unwrap();
    store
        .save_checkout_lease(&wire::CheckoutLease {
            project: task.project.clone(),
            item_id: None,
            item_number: 0,
            task_id: task.id.clone(),
            branch: format!("warpforge/task/{}", task.id),
            return_branch: Some("main".into()),
            return_commit: None,
            state: wire::CheckoutLeaseState::Held,
            held_reason: Some(REASON.into()),
            updated_at: 1,
        })
        .unwrap();
    let mut projects = test_projects();
    projects[0].path = dir.to_string_lossy().into_owned();
    (Daemon::spawn(projects, Some(store)), task.id)
}

fn assert_recovery(task: &Task) {
    assert_eq!(task.status, TaskStatus::Blocked);
    assert_eq!(task.blocked_kind, Some(wire::TaskBlockedKind::CheckoutHeld));
    assert!(task.blocked_reason.as_deref().unwrap().contains(REASON));
}

#[tokio::test]
async fn restart_model_change_and_stop_preserve_checkout_recovery() {
    let dir = tempfile::tempdir().unwrap();
    let (daemon, id) = interrupted_follow_up(dir.path(), "mock-acp-borrow.mjs");
    assert_recovery(&find_task(&daemon, &id).await.unwrap());

    daemon
        .send(Command::SessionConfigOptionResult {
            task_id: id.clone(),
            config_id: "model".into(),
            value: "next".into(),
            result: Ok(()),
        })
        .await;
    let changed = find_task(&daemon, &id).await.unwrap();
    assert_eq!(changed.model.as_deref(), Some("next"));
    assert_recovery(&changed);

    let mut events = daemon.subscribe();
    daemon.session_prompt(&id, "HANG", vec![]).await.unwrap();
    timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(Event::SessionUpdate {
                task_id,
                update: wire::SessionUpdate::UserMessage { text, .. },
            }) = events.recv().await
            {
                if task_id == id && text == "HANG" {
                    break;
                }
            }
        }
    })
    .await
    .expect("the follow-up turn starts");
    let active = find_task(&daemon, &id).await.unwrap();
    assert_eq!(active.status, TaskStatus::Running);
    assert_ne!(
        active.blocked_kind,
        Some(wire::TaskBlockedKind::CheckoutHeld)
    );
    daemon.cancel_task(&id).await.unwrap();
    assert_recovery(&find_task(&daemon, &id).await.unwrap());
    daemon.shutdown().await;
}

#[tokio::test]
async fn a_lost_session_drops_its_id_but_keeps_checkout_recovery() {
    let dir = tempfile::tempdir().unwrap();
    let (daemon, id) = interrupted_follow_up(dir.path(), "mock-acp-session-lost.mjs");
    let mut events = daemon.subscribe();
    daemon.session_prompt(&id, "fix it", vec![]).await.unwrap();
    let failed = wait_for_parent(&mut events, &id, "session lost", |t| {
        t.status == TaskStatus::Blocked && t.session_id.is_none()
    })
    .await;
    assert_recovery(&failed);
    assert_ne!(failed.blocked_reason.as_deref(), Some(REASON));
    daemon.shutdown().await;
}

#[tokio::test]
async fn a_failed_agent_start_keeps_checkout_recovery_and_explains_the_failure() {
    let dir = tempfile::tempdir().unwrap();
    // A NUL in the command fails spawn itself, before there is an ACP process.
    let (daemon, id) = interrupted_follow_up(dir.path(), "invalid\0command");
    let mut events = daemon.subscribe();
    daemon.session_prompt(&id, "fix it", vec![]).await.unwrap();
    let failed = wait_for_parent(&mut events, &id, "failed to start", |t| {
        t.blocked_reason
            .as_deref()
            .is_some_and(|s| s.contains("failed to start agent"))
    })
    .await;
    assert_recovery(&failed);
    daemon.shutdown().await;
}
