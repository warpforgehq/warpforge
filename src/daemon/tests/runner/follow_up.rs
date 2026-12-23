//! A Factory or local workflow task started from a conversation belongs to
//! it, and a message after its run ended continues that task in its own
//! checkout: no second pipeline and no second pull request.

use serde_json::json;

use super::*;

async fn agent_text(
    events: &mut tokio::sync::broadcast::Receiver<Event>,
    task_id: &str,
    needle: &str,
) -> String {
    timeout(Duration::from_secs(20), async {
        loop {
            if let Ok(Event::SessionUpdate {
                task_id: id,
                update: wire::SessionUpdate::AgentText { text },
            }) = events.recv().await
            {
                if id == task_id && text.contains(needle) {
                    break text;
                }
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {needle} on {task_id}"))
}

async fn reviewed_repo() -> Repo {
    let repo = factory_repo("name: placeholder\n").await;
    let reviewer = wf_agent(&repo.dir, "rev.state", "approve");
    let workflow = format!("name: Factory flow\nreview:\n  reviewers:\n    - agent: {reviewer}\n");
    std::fs::write(repo.work.join(".warpforge/workflows/test.yaml"), workflow).unwrap();
    repo
}

fn create_params(deliver: bool) -> serde_json::Value {
    json!({ "project": "demo", "prompt": "Ship the conversation's change",
            "agent": writing_agent(), "include_runtime_context": true,
            "parent_task_id": "t_chat", "workflow": "test",
            "worktree": true,
            "factory": { "deliver": deliver, "runLocation": "worktree" } })
}

#[tokio::test]
async fn a_delivered_factory_run_reports_to_its_conversation_and_takes_follow_ups_after_restart() {
    let repo = reviewed_repo().await;
    let db_path = repo.dir.path().join("warpforge.db");
    let daemon = Daemon::spawn(repo.projects.clone(), Store::open_at(&db_path).ok());
    let mut events = daemon.subscribe();
    let opened = fake_opener(&daemon).await;
    settings(&daemon, running_with(&writing_agent())).await;

    let created = rpc(&daemon, "task.create", create_params(true)).await;
    let task_id = created["taskId"].as_str().unwrap().to_string();
    let task = find_task(&daemon, &task_id).await.unwrap();
    assert_eq!(task.parent_task_id.as_deref(), Some("t_chat"));
    let delivered = wait_run(&mut events, "delivered", |run| {
        run.task_id.as_deref() == Some(task_id.as_str())
            && run.outcome == wire::ItemRunOutcome::Delivered
    })
    .await;
    let url = delivered.pr_url.clone().unwrap();
    let inbox = daemon.read_inbox("t_chat").await;
    assert_eq!(inbox.len(), 1, "one report, once the pull request opened");
    assert!(
        inbox[0].success && inbox[0].output.contains(&url),
        "{}",
        inbox[0].output
    );
    daemon.shutdown().await;

    let daemon = Daemon::spawn(repo.projects.clone(), Store::open_at(&db_path).ok());
    let mut events = daemon.subscribe();
    let opened_after = fake_opener(&daemon).await;
    daemon
        .session_prompt(&task_id, "Rename the output file", vec![])
        .await
        .expect("a follow-up on an ended run starts the task's own session");
    let reply = agent_text(&mut events, &task_id, "FOLLOW-UP").await;
    let worktree = find_task(&daemon, &task_id)
        .await
        .unwrap()
        .worktree
        .unwrap();
    assert!(reply.contains(&format!("cwd={worktree}")), "{reply}");
    assert!(reply.contains(&format!("pr={url}")), "{reply}");

    daemon
        .session_prompt(&task_id, "And update the README", vec![])
        .await
        .expect("the follow-up session takes the next message");
    agent_text(&mut events, &task_id, "IMPL-DONE").await;
    let after = status(&daemon).await;
    let entry = after.entries.iter().find(|e| e.task_id == task_id).unwrap();
    assert_eq!(entry.state, wire::RunnerEntryState::Delivered);
    assert_eq!(entry.pr_url.as_deref(), Some(url.as_str()));
    assert_eq!(opened.lock().unwrap().len(), 1);
    assert!(
        opened_after.lock().unwrap().is_empty(),
        "no second pull request"
    );
    daemon.shutdown().await;
}

#[tokio::test]
async fn a_project_folder_follow_up_remembers_a_settled_pull_request() {
    use wire::{ItemRunOutcome, TaskPullState};

    for (state, outcome, note) in [
        (TaskPullState::Merged, ItemRunOutcome::Merged, "was merged"),
        (
            TaskPullState::Closed,
            ItemRunOutcome::Rejected,
            "was closed without merging",
        ),
    ] {
        let repo = reviewed_repo().await;
        super::checkout::publish_and_branch(&repo).await;
        let db_path = repo.dir.path().join("warpforge.db");
        let daemon = Daemon::spawn(repo.projects.clone(), Store::open_at(&db_path).ok());
        let mut events = daemon.subscribe();
        fake_opener(&daemon).await;
        settings(&daemon, running_with(&writing_agent())).await;
        let mut params = create_params(true);
        params["worktree"] = json!(false);
        params["factory"]["runLocation"] = json!("checkout");
        let created = rpc(&daemon, "task.create", params).await;
        let id = created["taskId"].as_str().unwrap();
        let delivered = wait_run(&mut events, "delivered", |run| {
            run.task_id.as_deref() == Some(id) && run.outcome == ItemRunOutcome::Delivered
        })
        .await;
        wait_status(&daemon, "checkout released", |s| s.checkout.is_none()).await;
        daemon
            .event_tx
            .send(super::delivery::settled(
                id,
                state,
                delivered.pr_number.unwrap(),
            ))
            .ok()
            .expect("the bridge listens");
        wait_run(&mut events, "settled", |run| {
            run.id == delivered.id && run.outcome == outcome
        })
        .await;

        // Exercise both the live transition and recovery from persisted history.
        let daemon = if outcome == ItemRunOutcome::Rejected {
            daemon.shutdown().await;
            let restarted = Daemon::spawn(repo.projects.clone(), Store::open_at(&db_path).ok());
            events = restarted.subscribe();
            restarted
        } else {
            daemon
        };
        daemon
            .session_prompt(id, "What happened?", vec![])
            .await
            .unwrap();
        let reply = agent_text(&mut events, id, "FOLLOW-UP").await;
        let url = delivered.pr_url.unwrap();
        assert!(reply.contains(&format!("{url} {note}")), "{reply}");
        assert!(
            reply.contains("Do not open another pull request"),
            "{reply}"
        );
        assert!(!reply.contains("No pull request was opened"), "{reply}");
        daemon.shutdown().await;
    }
}

#[tokio::test]
async fn a_local_workflow_from_a_conversation_continues_without_a_pull_request() {
    let repo = reviewed_repo().await;
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let mut events = daemon.subscribe();
    let opened = fake_opener(&daemon).await;
    settings(&daemon, running_with(&writing_agent())).await;

    let mut params = create_params(false);
    params.as_object_mut().unwrap().remove("factory");
    params["tags"] = json!(["orchestrator", "workflow-subagent"]);
    let created = rpc(&daemon, "task.create", params).await;
    let task_id = created["taskId"].as_str().unwrap().to_string();
    wait_for_parent(&mut events, &task_id, "pipeline done", |t| {
        t.workflow_run
            .as_ref()
            .is_some_and(|w| w.stage == wire::WorkflowStage::Done)
    })
    .await;
    let inbox = daemon.read_inbox("t_chat").await;
    assert_eq!(inbox.len(), 1);
    assert!(
        inbox[0].output.contains("commit when ready"),
        "{}",
        inbox[0].output
    );

    daemon
        .session_prompt(&task_id, "Also cover the empty case", vec![])
        .await
        .expect("the ended run continues in its task");
    let reply = agent_text(&mut events, &task_id, "FOLLOW-UP").await;
    assert!(reply.contains("pr=none"), "{reply}");
    assert!(opened.lock().unwrap().is_empty());
    daemon.shutdown().await;
}

/// An ended run in the project folder: its own held checkout takes a
/// follow-up without being switched, and another run's follow-up waits
/// until the Factory has given that folder back.
#[tokio::test]
async fn a_held_project_folder_takes_only_its_own_runs_follow_up() {
    let dir = tempfile::tempdir().unwrap();
    let reviewer = wf_agent(&dir, "rev.state", "garbage");
    let repo = super::checkout::checkout_repo(&format!(
        "name: Junk flow\nreview:\n  reviewers:\n    - agent: {reviewer}\n"
    ))
    .await;
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let mut events = daemon.subscribe();

    let mut params = create_params(false);
    params.as_object_mut().unwrap().remove("factory");
    params["worktree"] = json!(false);
    params["tags"] = json!(["orchestrator", "workflow-subagent"]);
    let local = rpc(&daemon, "task.create", params).await["taskId"]
        .as_str()
        .unwrap()
        .to_string();
    wait_for_parent(&mut events, &local, "local run ends", |t| {
        t.workflow_run
            .as_ref()
            .is_some_and(|w| w.stage == wire::WorkflowStage::Failed)
    })
    .await;
    std::fs::remove_file(repo.work.join("factory-change.txt")).unwrap();

    let item = create_item(&daemon, "breaks", "none").await;
    settings(
        &daemon,
        wire::RunnerSettingsPatch {
            run_location: Some(wire::RunLocation::Checkout),
            ..running_with(&writing_agent())
        },
    )
    .await;
    enqueue(&daemon, &[&item]).await;
    let held = wait_status(&daemon, "checkout held", |s| {
        s.checkout
            .as_ref()
            .is_some_and(|l| l.state == wire::CheckoutLeaseState::Held)
    })
    .await;
    let lease = held.checkout.unwrap();

    let refused = daemon
        .session_prompt(&local, "Fix the review", vec![])
        .await
        .expect_err("another run's held folder refuses the follow-up");
    assert!(refused.contains("another Factory task holds"), "{refused}");

    daemon
        .session_prompt(&lease.task_id, "Finish it here", vec![])
        .await
        .expect("its own held folder takes the follow-up");
    let reply = agent_text(&mut events, &lease.task_id, "FOLLOW-UP").await;
    assert!(
        reply.contains(&format!("cwd={}", repo.work.display())),
        "{reply}"
    );
    let blocked = wait_for_parent(&mut events, &lease.task_id, "checkout recovery", |task| {
        task.status == TaskStatus::Blocked
            && task.blocked_kind == Some(wire::TaskBlockedKind::CheckoutHeld)
    })
    .await;
    assert_eq!(blocked.blocked_reason, lease.held_reason);
    assert_eq!(super::checkout::branch(&repo.work), lease.branch);
    let after = status(&daemon).await;
    assert_eq!(
        after.checkout.map(|l| l.state),
        Some(wire::CheckoutLeaseState::Held)
    );
    std::fs::remove_file(repo.work.join("factory-change.txt")).unwrap();
    ask(&daemon, |reply| RunnerCommand::RetryCheckout {
        project: "demo".into(),
        reply,
    })
    .await
    .unwrap();
    wait_status(&daemon, "checkout released", |s| s.checkout.is_none()).await;
    let after = find_task(&daemon, &lease.task_id).await.unwrap();
    assert_eq!(after.status, TaskStatus::Waiting);
    assert!(after.blocked_kind.is_none());
    daemon.shutdown().await;
}

/// A delivering run that changed nothing tells its conversation it
/// succeeded, without a pull request.
#[tokio::test]
async fn a_run_with_nothing_to_deliver_reports_success_to_its_conversation() {
    let repo = reviewed_repo().await;
    let lead = wf_agent(&repo.dir, "lead.state", "impl");
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let mut events = daemon.subscribe();
    let opened = fake_opener(&daemon).await;
    settings(&daemon, running_with(&lead)).await;

    let mut params = create_params(true);
    params["agent"] = json!(lead);
    let task_id = rpc(&daemon, "task.create", params).await["taskId"]
        .as_str()
        .unwrap()
        .to_string();
    wait_run(&mut events, "no changes", |run| {
        run.task_id.as_deref() == Some(task_id.as_str())
            && run.outcome == wire::ItemRunOutcome::NoChanges
    })
    .await;
    let inbox = daemon.read_inbox("t_chat").await;
    assert_eq!(inbox.len(), 1);
    assert!(inbox[0].success, "{}", inbox[0].output);
    assert!(
        inbox[0].output.contains("No changes to deliver."),
        "{}",
        inbox[0].output
    );
    assert!(opened.lock().unwrap().is_empty());
    daemon.shutdown().await;
}
