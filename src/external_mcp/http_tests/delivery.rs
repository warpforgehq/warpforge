use super::*;
use crate::daemon::actor::{runner::RunnerCommand, Command};
use crate::daemon::task::{Task, TaskStatus};
use crate::external_mcp::tasks::{Operation, TAG};
use crate::workflow_config;
use warpforge_protocol as wire;

pub(super) async fn reviewed_worktree(root: &std::path::Path, task_id: &str) -> (String, String) {
    let origin = root.join("origin.git");
    let seed = root.join("seed");
    let worktree = root.join("task-worktree");
    crate::daemon::diff::testsupport::git(
        root,
        &[
            "init",
            "-q",
            "--bare",
            "-b",
            "main",
            origin.to_str().unwrap(),
        ],
    )
    .await;
    crate::daemon::diff::testsupport::init_repo(&seed).await;
    crate::daemon::diff::testsupport::git(&seed, &["checkout", "-q", "-b", "main"]).await;
    std::fs::write(seed.join("base.txt"), "base\n").unwrap();
    crate::daemon::diff::testsupport::git(&seed, &["add", "."]).await;
    crate::daemon::diff::testsupport::git(&seed, &["commit", "-q", "-m", "seed"]).await;
    crate::daemon::diff::testsupport::git(&seed, &["push", "-q", origin.to_str().unwrap(), "main"])
        .await;
    crate::daemon::diff::testsupport::git(
        root,
        &[
            "clone",
            "-q",
            origin.to_str().unwrap(),
            worktree.to_str().unwrap(),
        ],
    )
    .await;
    crate::daemon::diff::testsupport::git(&worktree, &["config", "user.email", "t@t"]).await;
    crate::daemon::diff::testsupport::git(&worktree, &["config", "user.name", "t"]).await;
    let branch = format!("warpforge/task/{task_id}");
    crate::daemon::diff::testsupport::git(
        &worktree,
        &["checkout", "-q", "--no-track", "-b", &branch, "origin/main"],
    )
    .await;
    std::fs::write(worktree.join("reviewed.txt"), "approved change\n").unwrap();
    (
        worktree.to_string_lossy().into_owned(),
        origin.to_string_lossy().into_owned(),
    )
}

pub(super) fn seed_completed(
    fixture: &Fixture,
    task_id: &str,
    worktree: &str,
    reviewed_digest: String,
    unresolved_findings: bool,
) -> wire::RunnerEntry {
    let mut task = Task::new("test", "Fixture instructions", "codex", vec![TAG.into()]);
    task.id = task_id.into();
    task.title = "Reviewed fixture".into();
    task.status = TaskStatus::Done;
    task.worktree = Some(worktree.into());
    task.base_branch = Some("main".into());

    let entry = wire::RunnerEntry {
        task_id: task_id.into(),
        item_id: None,
        project: "test".into(),
        number: 0,
        title: task.title.clone(),
        priority: String::new(),
        position: 0,
        enqueued_at: 1,
        state: wire::RunnerEntryState::Running,
        workflow: Some("codex-claude-review".into()),
        agent: Some("codex".into()),
        model: None,
        run_location: wire::EntryRunLocation::Worktree,
        deliver: false,
        config_overrides: Default::default(),
        include_runtime_context: false,
        attachments: Vec::new(),
        resolved_location: Some(wire::RunLocation::Worktree),
        run_id: Some("fixture-run".into()),
        pr_url: None,
        pr_number: None,
        wait: None,
        updated_at: 1,
    };
    let operation = Operation {
        key: format!("operation-{task_id}"),
        fingerprint: "fixture-fingerprint".into(),
        task_id: task_id.into(),
        repository: REPO.into(),
        project: "test".into(),
        project_path: fixture.project.path.clone().into(),
        base: "main".into(),
        authorize_draft: false,
    };
    let store = fixture.store();
    store
        .insert_external_task(&operation, &task, &entry)
        .unwrap();
    store.delete_runner_entry(task_id).unwrap();
    store
        .upsert_item_run(&wire::ItemRun {
            id: "fixture-run".into(),
            project: "test".into(),
            item_id: String::new(),
            item_number: 0,
            item_title: task.title.clone(),
            task_id: Some(task_id.into()),
            workflow: "codex-claude-review".into(),
            agent: "codex".into(),
            model: None,
            enqueued_at: 1,
            dispatched_at: 2,
            finished_at: Some(3),
            pr_opened_at: None,
            merged_at: None,
            closed_at: None,
            rounds: 1,
            fix_rounds: 0,
            cost_usd: None,
            outcome: wire::ItemRunOutcome::Completed,
            detail: Some("pipeline completed without delivery".into()),
            pr_url: None,
            pr_number: None,
            run_location: Some(wire::RunLocation::Worktree),
            deliver: false,
        })
        .unwrap();
    let spec = workflow_config::load_workflow(
        std::path::Path::new(&fixture.project.path),
        "codex-claude-review",
    )
    .unwrap()
    .spec
    .unwrap();
    let mut workflow = crate::daemon::workflow::WorkflowRun::new(
        task_id.into(),
        "test".into(),
        spec,
        "codex".into(),
        None,
        Vec::new(),
        false,
        Default::default(),
    );
    workflow.state = crate::daemon::workflow::RunState::Done;
    workflow.last_verdict = Some(if unresolved_findings {
        crate::daemon::workflow::Verdict::RequestChanges
    } else {
        crate::daemon::workflow::Verdict::Approve
    });
    workflow.reviewed_digest = Some(reviewed_digest);
    if unresolved_findings {
        workflow
            .open_findings
            .push(crate::daemon::workflow::Finding {
                severity: crate::daemon::workflow::Severity::High,
                file: Some("reviewed.txt".into()),
                line: None,
                snippet: None,
                description: "The candidate still needs a blocking fix".into(),
                reviewer: "claude".into(),
            });
    }
    workflow.history.push(crate::daemon::workflow::StageRecord {
        kind: crate::daemon::workflow::StageKind::Review,
        task_id: "reviewer-child".into(),
        agent: "claude".into(),
        label: "review 1/1 (claude)".into(),
        status: wire::OrchNodeStatus::Complete,
    });
    let workflow_json = serde_json::to_string(&workflow).unwrap();
    store.save_workflow_run(task_id, &workflow_json).unwrap();
    entry
}

#[tokio::test]
async fn completed_reviewed_worktree_delivers_once_and_returns_the_pr() {
    let fixture = Fixture::new().await;
    let (worktree, _origin) = reviewed_worktree(fixture.root.path(), "t_completed").await;
    let project_path = fixture.project.path.clone();
    let digest = crate::daemon::actor::runner::review_digest(&project_path, &worktree)
        .await
        .unwrap();
    let _entry = seed_completed(&fixture, "t_completed", &worktree, digest, false);

    let daemon = fixture.daemon();
    let calls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let captured = calls.clone();
    let opener: crate::daemon::actor::runner::PrOpener =
        Arc::new(move |_repo, _title, _body, _base| {
            captured.lock().unwrap().push(());
            Box::pin(async { Ok(format!("https://github.com/{REPO}/pull/42")) })
        });
    daemon
        .send(Command::Runner(RunnerCommand::SetPrOpener(opener)))
        .await;
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));

    for id in [1, 2] {
        let response: Value = send(
            &url,
            tool("deliver_task", json!({"task_id": "t_completed"}), id),
            &token,
        )
        .await
        .json()
        .await
        .unwrap();
        assert_eq!(
            response["result"]["structuredContent"]["task_id"],
            "t_completed"
        );
    }
    let mut final_status = Value::Null;
    for id in 3..30 {
        let response: Value = send(
            &url,
            tool("get_task", json!({"task_id": "t_completed"}), id),
            &token,
        )
        .await
        .json()
        .await
        .unwrap();
        final_status = response["result"]["structuredContent"].clone();
        if final_status["delivery_status"] == "delivered" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(final_status["delivery_status"], "delivered");
    assert_eq!(
        final_status["draft_pr_url"],
        format!("https://github.com/{REPO}/pull/42")
    );
    assert_eq!(final_status["draft_pr_number"], 42);
    assert_eq!(
        calls.lock().unwrap().len(),
        1,
        "duplicate request opened one PR"
    );
    assert_eq!(fixture.store().load_runner_queue().unwrap().len(), 1);
    assert!(
        fixture
            .store()
            .external_task("t_completed")
            .unwrap()
            .unwrap()
            .authorize_draft
    );
    let saved = fixture.store().load_workflow_runs().unwrap();
    assert_eq!(
        saved.len(),
        1,
        "the existing review record remains attached"
    );
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn existing_queued_task_can_receive_late_delivery_authorization() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let created: Value = send(&url, tool("create_task", task(), 1), &token)
        .await
        .json()
        .await
        .unwrap();
    let id = created["result"]["structuredContent"]["task_id"]
        .as_str()
        .unwrap();

    for request_id in [2, 3] {
        let response: Value = send(
            &url,
            tool("deliver_task", json!({"task_id": id}), request_id),
            &token,
        )
        .await
        .json()
        .await
        .unwrap();
        assert_eq!(response["result"]["structuredContent"]["task_id"], id);
    }
    let entry = fixture.store().load_runner_queue().unwrap();
    assert_eq!(entry.len(), 1);
    assert!(entry[0].1.deliver);
    assert_eq!(fixture.store().load_tasks().unwrap().len(), 1);
    assert!(
        fixture
            .store()
            .external_task(id)
            .unwrap()
            .unwrap()
            .authorize_draft
    );
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn completed_workflow_with_open_findings_cannot_be_delivered() {
    let fixture = Fixture::new().await;
    let (worktree, _origin) = reviewed_worktree(fixture.root.path(), "t_findings").await;
    let digest = crate::daemon::actor::runner::review_digest(&fixture.project.path, &worktree)
        .await
        .unwrap();
    seed_completed(&fixture, "t_findings", &worktree, digest, true);
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let response: Value = send(
        &url,
        tool("deliver_task", json!({"task_id": "t_findings"}), 1),
        &token,
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(response["result"]["isError"], true);
    assert!(response["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("unresolved findings"));
    assert!(
        !fixture
            .store()
            .external_task("t_findings")
            .unwrap()
            .unwrap()
            .authorize_draft
    );
    assert!(fixture.store().load_runner_queue().unwrap().is_empty());
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn running_workflow_records_delivery_authorization_without_restarting() {
    let fixture = Fixture::new().await;
    let (worktree, _origin) = reviewed_worktree(fixture.root.path(), "t_active").await;
    let digest = crate::daemon::actor::runner::review_digest(&fixture.project.path, &worktree)
        .await
        .unwrap();
    let mut entry = seed_completed(&fixture, "t_active", &worktree, digest, false);
    entry.state = wire::RunnerEntryState::Running;
    let store = fixture.store();
    store.upsert_runner_entry(&entry).unwrap();
    let mut task = store.load_tasks().unwrap().remove(0);
    task.status = TaskStatus::Waiting;
    store.upsert_task(&task).unwrap();
    let workflow_json = store.load_workflow_runs().unwrap().remove(0).1;
    let mut workflow: crate::daemon::workflow::WorkflowRun =
        serde_json::from_str(&workflow_json).unwrap();
    workflow.state = crate::daemon::workflow::RunState::Paused {
        next: crate::daemon::workflow::StageKind::Review,
        reason: wire::WorkflowPauseReason::Restart,
        detail: "fixture stage checkpoint".into(),
    };
    workflow.last_verdict = None;
    workflow.reviewed_digest = None;
    store
        .save_workflow_run("t_active", &serde_json::to_string(&workflow).unwrap())
        .unwrap();
    let mut run = store.load_item_run("fixture-run").unwrap().unwrap();
    run.outcome = wire::ItemRunOutcome::Running;
    run.finished_at = None;
    store.upsert_item_run(&run).unwrap();

    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let response: Value = send(
        &url,
        tool("deliver_task", json!({"task_id": "t_active"}), 1),
        &token,
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(
        response["result"]["structuredContent"]["task_id"],
        "t_active"
    );
    let saved = fixture.store();
    let (_, entry) = saved.load_runner_queue().unwrap().pop().unwrap();
    assert!(entry.deliver);
    assert_eq!(entry.state, wire::RunnerEntryState::Running);
    assert_eq!(entry.run_id.as_deref(), Some("fixture-run"));
    assert!(saved.load_item_run("fixture-run").unwrap().unwrap().deliver);
    assert_eq!(
        saved.load_tasks().unwrap()[0].worktree.as_deref(),
        Some(worktree.as_str())
    );
    assert!(
        saved
            .external_task("t_active")
            .unwrap()
            .unwrap()
            .authorize_draft
    );
    assert_eq!(saved.load_workflow_runs().unwrap()[0].0, "t_active");
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn existing_task_delivery_requires_owner_write_authority() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let owner = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let created: Value = send(&url, tool("create_task", task(), 1), &owner)
        .await
        .json()
        .await
        .unwrap();
    let id = created["result"]["structuredContent"]["task_id"]
        .as_str()
        .unwrap();
    let no_write = Auth::test_token(claims(READ));
    assert_eq!(
        send(
            &url,
            tool("deliver_task", json!({"task_id": id}), 2),
            &no_write,
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    let mut other_owner = claims(&format!("{READ} {RUN}"));
    other_owner["sub"] = json!("auth0|not-owner");
    assert_eq!(
        send(
            &url,
            tool("deliver_task", json!({"task_id": id}), 3),
            &Auth::test_token(other_owner),
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    assert!(!fixture.store().load_runner_queue().unwrap()[0].1.deliver);
    assert!(
        !fixture
            .store()
            .external_task(id)
            .unwrap()
            .unwrap()
            .authorize_draft
    );
    service.abort();
    daemon.shutdown().await;
}
