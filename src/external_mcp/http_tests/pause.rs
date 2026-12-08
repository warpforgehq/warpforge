use super::*;

#[tokio::test]
async fn pause_resume_uses_the_same_checkpoint_and_diagnostics_are_native() {
    let fixture = Fixture::new().await;
    let mock = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/mock-acp-workflow.mjs"
    );
    let codex_state = fixture.root.path().join("codex.state");
    let claude_state = fixture.root.path().join("claude.state");
    let store = fixture.store();
    store
        .save_runner_settings(&RunnerSettings {
            project: "test".into(),
            max_concurrent: 1,
            min_free_gb: 10_000,
            ..RunnerSettings::defaults("test")
        })
        .unwrap();
    let mut agents = store.load_agents().unwrap();
    agents
        .iter_mut()
        .find(|agent| agent.id == "codex")
        .unwrap()
        .acp_command = format!(
        "node {mock} {} slow-impl slow-fix fix",
        codex_state.display()
    );
    agents
        .iter_mut()
        .find(|agent| agent.id == "claude")
        .unwrap()
        .acp_command = format!("node {mock} {} reject approve", claude_state.display());
    store.save_agents(&agents).unwrap();
    drop(store);

    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let created = call(&url, &token, "create_task", task()).await["structuredContent"].clone();
    let task_id = created["task_id"].as_str().unwrap().to_string();
    let read_token = Auth::test_token(claims(READ));
    assert_eq!(
        send(
            &url,
            tool("pause_task", json!({"task_id": task_id}), 8),
            &read_token
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    let second = call(
        &url,
        &token,
        "create_task",
        json!({
            "operation_key": "fixture-second", "repository": REPO, "base": "main",
            "title": "Queued fixture", "instructions": "Wait behind the paused workflow",
            "workflow": "codex-claude-review", "implementer": "codex", "reviewer": "claude"
        }),
    )
    .await["structuredContent"]["task_id"]
        .as_str()
        .unwrap()
        .to_string();

    // Keep both entries queued until the fixture's approved GitHub URL has
    // been replaced with a local bare remote for native worktree setup.
    crate::daemon::diff::testsupport::git(
        &fixture.config.project_path,
        &["symbolic-ref", "HEAD", "refs/heads/main"],
    )
    .await;
    crate::daemon::diff::testsupport::git(
        &fixture.config.project_path,
        &["commit", "--allow-empty", "-m", "fixture base"],
    )
    .await;
    let remote = fixture.root.path().join("remote.git");
    let cloned = tokio::process::Command::new("git")
        .args(["clone", "--bare"])
        .arg(&fixture.config.project_path)
        .arg(&remote)
        .output()
        .await
        .unwrap();
    assert!(
        cloned.status.success(),
        "{}",
        String::from_utf8_lossy(&cloned.stderr)
    );
    let updated = tokio::process::Command::new("git")
        .arg("-C")
        .arg(&fixture.config.project_path)
        .args(["remote", "set-url", "origin"])
        .arg(&remote)
        .output()
        .await
        .unwrap();
    assert!(
        updated.status.success(),
        "{}",
        String::from_utf8_lossy(&updated.stderr)
    );
    let (reply, result) = oneshot::channel();
    daemon
        .send(Command::Runner(RunnerCommand::UpdateSettings {
            project: "test".into(),
            patch: warpforge_protocol::RunnerSettingsPatch {
                min_free_gb: Some(0),
                ..Default::default()
            },
            reply,
        }))
        .await;
    result
        .await
        .unwrap()
        .expect("release the disposable disk gate");

    let fixing = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        loop {
            let task = daemon
                .tasks()
                .await
                .into_iter()
                .find(|task| task.id == task_id)
                .expect("parent Factory task remains present");
            if task
                .workflow_run
                .as_ref()
                .is_some_and(|run| run.stage == warpforge_protocol::WorkflowStage::Fix)
                && task.workflow_run.as_ref().unwrap().round == 1
            {
                break task;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    })
    .await;
    let fixing = match fixing {
        Ok(task) => task,
        Err(error) => panic!(
            "workflow should reach its first repair stage: {error}; tasks={:#?}; entries={:#?}",
            daemon.tasks().await,
            runner_entries(&daemon).await
        ),
    };
    let worktree = fixing.worktree.clone();
    let pause = call(&url, &token, "pause_task", json!({"task_id": task_id})).await;
    assert_eq!(pause["structuredContent"]["pause_requested"], true);

    let paused = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let task = daemon
                .tasks()
                .await
                .into_iter()
                .find(|task| task.id == task_id)
                .unwrap();
            if task
                .workflow_run
                .as_ref()
                .and_then(|run| run.waiting.as_ref())
                .is_some_and(|waiting| waiting.kind == warpforge_protocol::WorkflowWaitKind::Paused)
            {
                break task;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("native soft pause should land at a stage boundary");
    let run = paused.workflow_run.as_ref().unwrap();
    assert_eq!(run.round, 1);
    assert_eq!(
        run.verdict,
        Some(warpforge_protocol::WorkflowVerdict::RequestChanges)
    );
    assert_eq!(paused.worktree, worktree);

    let diagnostics =
        call(&url, &token, "queue_diagnostics", json!({})).await["structuredContent"].clone();
    assert_eq!(
        diagnostics["paused_workflows_occupying_slots"][0]["task_id"],
        task_id
    );
    let queued = diagnostics["native_status"]["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["taskId"].as_str() == Some(second.as_str()))
        .unwrap();
    assert_eq!(queued["state"], "queued");
    assert_eq!(diagnostics["native_status"]["hold"]["kind"], "slots");

    let resumed = call(&url, &token, "resume_task", json!({"task_id": task_id})).await;
    assert_eq!(resumed["structuredContent"]["resumed"], true);
    let next = daemon
        .tasks()
        .await
        .into_iter()
        .find(|task| task.id == task_id)
        .expect("resume keeps the existing parent task");
    assert_eq!(next.id, task_id);
    assert_eq!(next.worktree, worktree);
    assert!(next.workflow_run.as_ref().unwrap().round >= 1);
    assert_eq!(
        next.workflow_run.as_ref().unwrap().verdict,
        Some(warpforge_protocol::WorkflowVerdict::RequestChanges),
        "resume keeps the review checkpoint until the next reviewer result"
    );
    let entries = runner_entries(&daemon).await;
    assert_eq!(entries.len(), 2, "resume must not create replacement tasks");
    assert_eq!(
        entries
            .iter()
            .filter(|entry| entry.task_id.as_str() == task_id.as_str())
            .count(),
        1,
        "the original Factory entry remains unique"
    );
    service.abort();
    daemon.shutdown().await;
}
