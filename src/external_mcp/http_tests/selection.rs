use super::*;

#[tokio::test]
async fn each_execution_mode_reaches_native_factory_with_its_agent_workflow_and_model() {
    let fixture = Fixture::new().await;
    fixture.set_agent("claude", true, &["opus", "sonnet"]);
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    // (workflow, implementer, reviewer, model)
    let modes = [
        ("codex-claude-review", "codex", "claude", None),
        ("claude-codex-review", "claude", "codex", Some("sonnet")),
        ("review-loop", "claude", "claude", Some("opus")),
        ("review-loop", "codex", "codex", None),
    ];
    for (index, (workflow, implementer, reviewer, model)) in modes.into_iter().enumerate() {
        let mut request = pair(&format!("mode-{index}"), workflow, implementer, reviewer);
        if let Some(model) = model {
            request["model"] = json!(model);
        }
        let created = create(&url, &token, request).await;
        let id = created["structuredContent"]["task_id"]
            .as_str()
            .unwrap_or_else(|| panic!("{workflow} {implementer}/{reviewer}: {created}"))
            .to_string();
        let stored = daemon
            .tasks()
            .await
            .into_iter()
            .find(|t| t.id == id)
            .unwrap();
        assert_eq!(stored.agent, implementer);
        assert_eq!(stored.model.as_deref(), model);
        let entry = runner_entries(&daemon)
            .await
            .into_iter()
            .find(|e| e.task_id == id)
            .unwrap();
        assert_eq!(entry.workflow.as_deref(), Some(workflow));
        assert_eq!(entry.agent.as_deref(), Some(implementer));
        assert_eq!(entry.model.as_deref(), model);
        assert_eq!(
            entry.run_location,
            warpforge_protocol::EntryRunLocation::Worktree
        );
        assert!(!entry.deliver, "delivery stays off unless authorized");
        let status = call(&url, &token, "get_task", json!({"task_id": id})).await;
        assert_eq!(status["structuredContent"]["workflow"], workflow);
        assert_eq!(status["structuredContent"]["agent"], implementer);
        assert_eq!(status["structuredContent"]["model"], json!(model));
    }
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn a_workflow_that_would_run_other_agents_is_refused_and_stores_nothing() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let cases = [
        // The workflow pins Codex to implement: a Claude request must not fall back to it.
        (
            "codex-claude-review",
            "claude",
            "claude",
            "implements with codex, not claude",
        ),
        (
            "codex-claude-review",
            "codex",
            "codex",
            "reviews with claude, not codex",
        ),
        (
            "claude-codex-review",
            "codex",
            "claude",
            "implements with claude, not codex",
        ),
        (
            "claude-codex-review",
            "claude",
            "claude",
            "reviews with codex, not claude",
        ),
        // The built-in loop reviews with the lead agent.
        (
            "review-loop",
            "claude",
            "codex",
            "reviews with claude, not codex",
        ),
    ];
    for (index, (workflow, implementer, reviewer, expected)) in cases.into_iter().enumerate() {
        let refused = create(
            &url,
            &token,
            pair(&format!("bad-{index}"), workflow, implementer, reviewer),
        )
        .await;
        let message = error_text(&refused);
        assert!(message.contains(expected), "{workflow}: {message}");
    }
    assert!(fixture.store().load_runner_queue().unwrap().is_empty());
    assert!(daemon.tasks().await.is_empty());
    assert!(fixture.store().external_task("bad-0").unwrap().is_none());
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn unsupported_agents_workflows_and_models_get_clear_errors() {
    let fixture = Fixture::new().await.with_workflows(&[
        "codex-claude-review",
        "review-loop",
        "verify-review-loop",
        "ghost",
    ]);
    fixture.set_agent("claude", true, &["opus", "sonnet"]);
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let refused = |request: Value| {
        let (url, token) = (url.clone(), token.clone());
        async move { error_text(&create(&url, &token, request).await) }
    };
    let message = refused(pair("a", "review-loop", "gemini", "claude")).await;
    assert!(
        message.contains("unsupported implementer `gemini`") && message.contains("codex, claude"),
        "{message}"
    );
    let message = refused(pair("b", "review-loop", "claude", "opencode")).await;
    assert!(
        message.contains("unsupported reviewer `opencode`"),
        "{message}"
    );
    // Not in the owner's list, though the native project has it.
    let message = refused(pair("c", "plan-review-loop", "claude", "claude")).await;
    assert!(
        message.contains("not enabled") && message.contains("codex-claude-review, review-loop"),
        "{message}"
    );
    // Listed by the owner but absent from the project.
    let message = refused(pair("d", "ghost", "claude", "claude")).await;
    assert!(
        message.contains("does not exist in the approved project"),
        "{message}"
    );
    // Listed and native, but its verify stage cannot run in a worktree.
    let message = refused(pair("e", "verify-review-loop", "claude", "claude")).await;
    assert!(message.contains("verify stage"), "{message}");
    // Not a model the agent offers: no silent fallback to its default.
    let mut request = pair("f", "review-loop", "claude", "claude");
    request["model"] = json!("gpt-nonexistent");
    let message = refused(request).await;
    assert!(
        message.contains("not offered by agent claude") && message.contains("opus, sonnet"),
        "{message}"
    );
    let mut request = pair("g", "review-loop", "claude", "claude");
    request["model"] = json!(" ");
    assert!(refused(request).await.contains("invalid model"));
    // A workflow that pins the implementer's model leaves no room for one.
    let pinned = fixture.project.path.clone();
    let file = std::path::Path::new(&pinned).join(".warpforge/workflows/pinned.yaml");
    std::fs::write(&file, "version: 1\nname: Pinned\nimplement:\n  agent: claude\n  model: opus\nreview:\n  reviewers:\n    - agent: claude\n").unwrap();
    let mut request = pair("h", "pinned", "claude", "claude");
    request["model"] = json!("sonnet");
    let config = {
        let mut config = (*fixture.config).clone();
        config.workflows.push("pinned".into());
        config
    };
    let direct: CreateTask = serde_json::from_value(request).unwrap();
    let spec = crate::workflow_config::load_workflow(std::path::Path::new(&pinned), "pinned")
        .unwrap()
        .spec
        .unwrap();
    direct.validate(&config).unwrap();
    assert!(direct
        .check_workflow(&spec)
        .unwrap_err()
        .contains("pins its own model"));
    assert!(fixture.store().load_runner_queue().unwrap().is_empty());
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn a_disabled_agent_is_refused_before_anything_is_queued() {
    let fixture = Fixture::new().await;
    fixture.set_agent("codex", false, &[]);
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let message = error_text(
        &create(
            &url,
            &token,
            pair("off", "claude-codex-review", "claude", "codex"),
        )
        .await,
    );
    assert!(message.contains("agent codex is not enabled"), "{message}");
    // A pair that does not involve the disabled agent still works.
    let ok = create(&url, &token, pair("on", "review-loop", "claude", "claude")).await;
    assert!(ok["structuredContent"]["task_id"].is_string(), "{ok}");
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn selection_keeps_idempotency_authorization_and_task_identity() {
    let fixture = Fixture::new().await;
    fixture.set_agent("claude", true, &["opus", "sonnet"]);
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let mut request = pair("same", "claude-codex-review", "claude", "codex");
    request["model"] = json!("opus");
    request["authorize_draft"] = json!(true);
    let first = create(&url, &token, request.clone()).await;
    let id = first["structuredContent"]["task_id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(first["structuredContent"]["replayed"], false);
    let replay = create(&url, &token, request.clone()).await;
    assert_eq!(replay["structuredContent"]["task_id"], id.as_str());
    assert_eq!(replay["structuredContent"]["replayed"], true);
    // Explicit draft authorization reaches the native entry; selection never implies it.
    let (_, entry) = fixture.store().load_runner_queue().unwrap().pop().unwrap();
    assert!(entry.deliver);
    // A key is bound to its agent selection: neither another model nor another workflow reuses it.
    for (field, value) in [
        ("model", "sonnet"),
        ("workflow", "review-loop"),
        ("reviewer", "claude"),
    ] {
        let mut changed = request.clone();
        changed[field] = json!(value);
        let message = error_text(&create(&url, &token, changed).await);
        assert!(
            message.contains("already bound to different parameters"),
            "{field}: {message}"
        );
    }
    assert_eq!(fixture.store().load_runner_queue().unwrap().len(), 1);
    // The read scope alone cannot create or cancel, whatever it selects.
    let read = Auth::test_token(claims(READ));
    let denied = send(
        &url,
        tool(
            "create_task",
            pair("ro", "review-loop", "claude", "claude"),
            9,
        ),
        &read,
    )
    .await;
    assert_eq!(denied.status(), reqwest::StatusCode::FORBIDDEN);
    // Another owner's token is still rejected before any selection is read.
    let stranger = Auth::test_token({
        let mut stranger = claims(&format!("{READ} {RUN}"));
        stranger["sub"] = json!("auth0|someone-else");
        stranger
    });
    let denied = send(
        &url,
        tool(
            "create_task",
            pair("so", "review-loop", "claude", "claude"),
            9,
        ),
        &stranger,
    )
    .await;
    assert_eq!(denied.status(), reqwest::StatusCode::UNAUTHORIZED);
    // Repository and base restrictions are unchanged.
    let mut other = pair("repo", "review-loop", "claude", "claude");
    other["repository"] = json!("someone/else");
    assert!(error_text(&create(&url, &token, other).await).contains("unapproved repository"));
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn the_catalog_offers_the_approved_workflows_agents_and_a_model_without_requiring_it() {
    let fixture = Fixture::new()
        .await
        .with_workflows(&["review-loop", "codex-claude-review"]);
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let listing: Value = send(
        &url,
        json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
        &token,
    )
    .await
    .json()
    .await
    .unwrap();
    let create = listing["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == "create_task")
        .unwrap();
    let properties = &create["inputSchema"]["properties"];
    assert_eq!(
        properties["workflow"]["enum"],
        json!(["review-loop", "codex-claude-review"])
    );
    assert_eq!(
        properties["implementer"]["enum"],
        json!(["codex", "claude", "opencode"])
    );
    assert_eq!(properties["reviewer"]["enum"], json!(["codex", "claude"]));
    assert_eq!(properties["model"]["type"], "string");
    let required = create["inputSchema"]["required"].as_array().unwrap();
    assert!(!required.iter().any(|name| name == "model"));
    service.abort();
    daemon.shutdown().await;
}

#[test]
fn old_configs_and_requests_keep_working_and_workflow_lists_are_validated() {
    let base = json!({
        "port": 8789, "resource": "https://wf.example/mcp",
        "issuer": "https://tenant.example/", "jwks": "https://tenant.example/jwks",
        "owner_subject": "auth0|owner", "oauth_client_id": "pilot", "repository": REPO, "project": "test",
        "project_path": "/tmp/repo", "base": "main",
    });
    let config: Config = serde_json::from_value(base.clone()).unwrap();
    assert_eq!(
        config.workflows,
        ["codex-claude-review", "claude-codex-review", "review-loop"]
    );
    let path = std::env::temp_dir().join(format!("wf-config-{}.json", std::process::id()));
    for (workflows, valid) in [
        (json!(["review-loop"]), true),
        (json!([]), false),
        (json!(["../escape"]), false),
        (json!(["has space"]), false),
    ] {
        let mut value = base.clone();
        value["workflows"] = workflows;
        std::fs::write(&path, value.to_string()).unwrap();
        assert_eq!(Config::load(&path).is_ok(), valid);
    }
    std::fs::remove_file(path).unwrap();
    // A request written before `model` existed serializes to the same fingerprint.
    let request: CreateTask = serde_json::from_value(task()).unwrap();
    assert!(!serde_json::to_string(&request).unwrap().contains("model"));
    // Unknown fields are still rejected rather than ignored.
    let mut typo = task();
    typo["reviewer_model"] = json!("opus");
    assert!(serde_json::from_value::<CreateTask>(typo).is_err());
}
