use super::*;

#[tokio::test]
async fn workflow_response_uses_native_barriers_and_rejects_wrong_repository() {
    let fixture = Fixture::new().await;
    let mock = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/mock-acp-workflow.mjs"
    );
    let state = fixture.root.path().join("workflow.state");
    let store = fixture.store();
    let mut agents = store.load_agents().unwrap();
    let codex = agents.iter_mut().find(|agent| agent.id == "codex").unwrap();
    codex.acp_command = format!("node {mock} {} question plan impl", state.display());
    store.save_agents(&agents).unwrap();
    std::fs::write(
        fixture
            .config
            .project_path
            .join(".warpforge/workflows/test.yaml"),
        "name: MCP owner response\nplan: {}\nreview:\n  reviewers:\n    - agent: claude\n",
    )
    .unwrap();

    let daemon = fixture.daemon();
    let (tx, rx) = tokio::sync::oneshot::channel();
    daemon
        .send(crate::daemon::Command::CreateWorkflowTask {
            project: "test".into(),
            prompt: "exercise the external owner response".into(),
            agent: "codex".into(),
            tags: vec![crate::external_mcp::tasks::TAG.into()],
            worktree: false,
            worktree_base: Default::default(),
            workflow: "test".into(),
            attachments: vec![],
            default_model: None,
            include_runtime_context: false,
            config_overrides: std::collections::HashMap::new(),
            parent_task_id: None,
            backlog_item_id: None,
            reply: tx,
        })
        .await;
    let task_id = rx.await.unwrap().expect("native workflow created");

    let waiting = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            if let Some(task) = daemon
                .tasks()
                .await
                .into_iter()
                .find(|task| task.id == task_id)
            {
                if let Some(waiting) = task
                    .workflow_run
                    .as_ref()
                    .and_then(|run| run.waiting.as_ref())
                    .filter(|waiting| {
                        waiting.kind == warpforge_protocol::WorkflowWaitKind::Question
                    })
                {
                    break waiting.clone();
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("workflow should reach its native question barrier");
    let barrier_id = waiting.barrier_id.expect("barrier id");
    let operation = json!({
        "key": "owner-response-test",
        "fingerprint": "test",
        "task_id": task_id,
        "repository": REPO,
        "project": "test",
        "project_path": fixture.config.project_path,
        "base": "main",
        "authorize_draft": false
    });
    rusqlite::Connection::open(fixture.root.path().join("fixture.db"))
        .unwrap()
        .execute(
            "INSERT INTO external_mcp_operations (operation_key, task_id, project, operation_json) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["owner-response-test", task_id, "test", operation.to_string()],
        )
        .unwrap();

    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let stale = call(
        &url,
        &token,
        "respond_to_workflow",
        json!({
            "task_id": task_id,
            "barrier_id": "stale-barrier",
            "action": "reply",
            "message": "answer"
        }),
    )
    .await;
    assert!(error_text(&stale).contains("stale"));

    let answered = call(
        &url,
        &token,
        "respond_to_workflow",
        json!({
            "task_id": task_id,
            "barrier_id": barrier_id,
            "action": "reply",
            "message": "owner answer"
        }),
    )
    .await;
    assert_eq!(answered["structuredContent"]["applied"], true);

    let mut unauthorized_repository = operation;
    unauthorized_repository["repository"] = json!("other/repository");
    rusqlite::Connection::open(fixture.root.path().join("fixture.db"))
        .unwrap()
        .execute(
            "UPDATE external_mcp_operations SET operation_json = ?1 WHERE task_id = ?2",
            rusqlite::params![unauthorized_repository.to_string(), task_id],
        )
        .unwrap();
    let blocked = call(
        &url,
        &token,
        "respond_to_workflow",
        json!({
            "task_id": task_id,
            "barrier_id": barrier_id,
            "action": "reply",
            "message": "should not reach native workflow"
        }),
    )
    .await;
    assert!(error_text(&blocked).contains("external task not found"));

    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn workflow_response_delegates_decisions_and_rejects_stale_barriers() {
    let fixture = Fixture::new().await;
    let mock = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/mock-acp-workflow.mjs"
    );
    let store = fixture.store();
    let mut agents = store.load_agents().unwrap();
    let codex = agents.iter_mut().find(|agent| agent.id == "codex").unwrap();
    codex.acp_command = format!(
        "node {mock} {} impl",
        fixture.root.path().join("implement.state").display()
    );
    let claude = agents
        .iter_mut()
        .find(|agent| agent.id == "claude")
        .unwrap();
    claude.acp_command = format!(
        "node {mock} {} reject",
        fixture.root.path().join("review.state").display()
    );
    store.save_agents(&agents).unwrap();
    std::fs::write(
        fixture.config.project_path.join(".warpforge/workflows/test.yaml"),
        "name: MCP owner decision\nreview:\n  max_rounds: 1\n  on_limit: ask\n  reviewers:\n    - agent: claude\n",
    )
    .unwrap();

    let daemon = fixture.daemon();
    let (tx, rx) = tokio::sync::oneshot::channel();
    daemon
        .send(crate::daemon::Command::CreateWorkflowTask {
            project: "test".into(),
            prompt: "exercise the external owner decision".into(),
            agent: "codex".into(),
            tags: vec![crate::external_mcp::tasks::TAG.into()],
            worktree: false,
            worktree_base: Default::default(),
            workflow: "test".into(),
            attachments: vec![],
            default_model: None,
            include_runtime_context: false,
            config_overrides: std::collections::HashMap::new(),
            parent_task_id: None,
            backlog_item_id: None,
            reply: tx,
        })
        .await;
    let task_id = rx.await.unwrap().expect("native workflow created");
    let waiting = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            if let Some(task) = daemon
                .tasks()
                .await
                .into_iter()
                .find(|task| task.id == task_id)
            {
                if let Some(waiting) = task
                    .workflow_run
                    .as_ref()
                    .and_then(|run| run.waiting.as_ref())
                    .filter(|waiting| waiting.kind == warpforge_protocol::WorkflowWaitKind::Limit)
                {
                    break waiting.clone();
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("workflow should reach its native limit barrier");
    let barrier_id = waiting.barrier_id.expect("barrier id");
    let operation = json!({
        "key": "owner-decision-test",
        "fingerprint": "test",
        "task_id": task_id,
        "repository": REPO,
        "project": "test",
        "project_path": fixture.config.project_path,
        "base": "main",
        "authorize_draft": false
    });
    rusqlite::Connection::open(fixture.root.path().join("fixture.db"))
        .unwrap()
        .execute(
            "INSERT INTO external_mcp_operations (operation_key, task_id, project, operation_json) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["owner-decision-test", task_id, "test", operation.to_string()],
        )
        .unwrap();

    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let stale = call(
        &url,
        &token,
        "respond_to_workflow",
        json!({
            "task_id": task_id,
            "barrier_id": "stale-barrier",
            "action": "decide",
            "decision": "stop"
        }),
    )
    .await;
    assert!(error_text(&stale).contains("stale"));

    let stopped = call(
        &url,
        &token,
        "respond_to_workflow",
        json!({
            "task_id": task_id,
            "barrier_id": barrier_id,
            "action": "decide",
            "decision": "stop"
        }),
    )
    .await;
    assert_eq!(stopped["structuredContent"]["applied"], true);
    assert!(daemon.tasks().await.into_iter().any(|task| {
        task.id == task_id && task.status == crate::daemon::task::TaskStatus::Interrupted
    }));

    service.abort();
    daemon.shutdown().await;
}
