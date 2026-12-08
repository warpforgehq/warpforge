use super::*;

#[tokio::test]
async fn oauth_rejects_bad_tokens_and_checks_each_operation_scope() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let attempted = tool("health", json!({}), 1);
    let response = reqwest::Client::new()
        .post(&url)
        .json(&attempted)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(response.headers()[WWW_AUTHENTICATE]
        .to_str()
        .unwrap()
        .contains(DISCOVERY));
    let discovery = reqwest::get(format!("{}{DISCOVERY}", url.trim_end_matches("/mcp")))
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(discovery["resource"], "https://wf.example/mcp");
    assert_eq!(discovery["scopes_supported"], json!([READ, RUN]));
    let expires = chrono::Utc::now().timestamp() - 1;
    for (field, invalid) in [
        ("iss", json!("https://other.example/")),
        ("sub", json!("someone")),
        ("azp", json!("different-client")),
        ("aud", json!("https://other.example/mcp")),
        ("exp", json!(expires)),
    ] {
        let mut claims = claims(READ);
        claims[field] = invalid;
        let response = send(&url, attempted.clone(), &Auth::test_token(claims)).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{field}");
    }
    let signed = Auth::test_token(claims(READ));
    let (original, _) = signed.rsplit_once('.').unwrap();
    let modified = format!("{original}.AAAA");
    assert_eq!(
        send(&url, attempted.clone(), &modified).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(&url, attempted, &signed).await.status(),
        StatusCode::OK
    );
    let write = tool("create_task", task(), 1);
    assert_eq!(
        send(&url, write, &signed).await.status(),
        StatusCode::FORBIDDEN
    );
    let response_args = json!({
        "task_id": "t_not-owned-by-this-integration",
        "barrier_id": "t_not-owned-by-this-integration:1",
        "action": "decide",
        "decision": "stop"
    });
    assert_eq!(
        send(
            &url,
            tool("respond_to_workflow", response_args.clone(), 4),
            &signed
        )
        .await
        .status(),
        StatusCode::FORBIDDEN,
        "workflow response requires both read and run scopes"
    );
    let mut other_owner = claims(&format!("{READ} {RUN}"));
    other_owner["sub"] = json!("auth0|someone-else");
    let mut draft = task();
    draft["authorize_draft"] = json!(true);
    assert_eq!(
        send(
            &url,
            tool("create_task", draft, 3),
            &Auth::test_token(other_owner)
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    let other_owner = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let mut wrong_owner = claims(&format!("{READ} {RUN}"));
    wrong_owner["sub"] = json!("auth0|someone-else");
    assert_eq!(
        send(
            &url,
            tool("respond_to_workflow", response_args, 5),
            &Auth::test_token(wrong_owner)
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED,
        "workflow response still requires the configured OAuth owner"
    );
    let missing_task = call(
        &url,
        &other_owner,
        "respond_to_workflow",
        json!({
            "task_id": "t_not-owned-by-this-integration",
            "barrier_id": "t_not-owned-by-this-integration:1",
            "action": "decide",
            "decision": "stop"
        }),
    )
    .await;
    assert!(error_text(&missing_task).contains("external task not found"));
    let response = reqwest::Client::new()
        .post(&url)
        .header("Origin", "https://other.example")
        .bearer_auth(signed)
        .json(&tool("health", json!({}), 2))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert!(fixture.store().load_tasks().unwrap().is_empty());
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn draft_delivery_requires_owner_identity_and_write_scope() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let mut request = task();
    request["authorize_draft"] = json!(true);
    let no_write_scope = Auth::test_token(claims(READ));
    let response = send(
        &url,
        tool("create_task", request.clone(), 1),
        &no_write_scope,
    )
    .await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(fixture.store().load_tasks().unwrap().len(), 0);
    assert_eq!(fixture.store().load_runner_queue().unwrap().len(), 0);

    let mut other_owner = claims(&format!("{READ} {RUN}"));
    other_owner["sub"] = json!("auth0|not-owner");
    let response = send(
        &url,
        tool("create_task", request, 2),
        &Auth::test_token(other_owner),
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(fixture.store().load_tasks().unwrap().len(), 0);
    assert_eq!(fixture.store().load_runner_queue().unwrap().len(), 0);
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn existing_tunnel_resource_and_distinct_auth0_audience_can_be_reused() {
    let mut fixture = Fixture::new().await;
    let config = Arc::get_mut(&mut fixture.config).unwrap();
    config.resource = "https://wf.example/v1/mcp/tunnel_11111111111111111111111111111111"
        .parse()
        .unwrap();
    config.audience = Some("https://audience.example/api".into());
    config.read_scope = "custom:read".into();
    config.run_scope = "custom:develop".into();
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let metadata = format!(
        "{}{}",
        url.trim_end_matches("/mcp"),
        fixture.config.metadata_path()
    );
    let response: Value = reqwest::get(metadata).await.unwrap().json().await.unwrap();
    assert_eq!(response["resource"], fixture.config.resource.as_str());
    assert_eq!(
        response["scopes_supported"],
        json!(["custom:read", "custom:develop"])
    );
    let mut payload = claims("custom:read");
    payload["aud"] = "https://audience.example/api".into();
    let token = Auth::test_token(payload);
    let response: Value = send(
        &url,
        json!({"jsonrpc":"2.0", "id":1, "method":"tools/list"}),
        &token,
    )
    .await
    .json()
    .await
    .unwrap();
    let tools = response["result"]["tools"].as_array().unwrap();
    let mut names: Vec<_> = tools
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "cancel_task",
            "create_backlog_task",
            "create_task",
            "deliver_task",
            "get_backlog_task",
            "get_quotas",
            "get_task",
            "get_task_output",
            "health",
            "list_backlog_tasks",
            "list_tasks",
            "pause_task",
            "queue_diagnostics",
            "respond_to_permission",
            "respond_to_workflow",
            "resume_task",
            "send_session_message",
            "update_backlog_task",
        ]
    );
    for name in [
        "create_backlog_task",
        "deliver_task",
        "pause_task",
        "respond_to_permission",
        "respond_to_workflow",
        "resume_task",
        "send_session_message",
        "update_backlog_task",
    ] {
        let write = tools.iter().find(|tool| tool["name"] == name).unwrap();
        assert_eq!(
            write["securitySchemes"][0]["scopes"],
            json!(["custom:read", "custom:develop"])
        );
    }
    for name in [
        "list_backlog_tasks",
        "get_backlog_task",
        "queue_diagnostics",
    ] {
        let read = tools.iter().find(|tool| tool["name"] == name).unwrap();
        assert_eq!(read["securitySchemes"][0]["scopes"], json!(["custom:read"]));
    }
    let create = tools
        .iter()
        .find(|tool| tool["name"] == "create_task")
        .unwrap();
    assert_eq!(
        create["securitySchemes"][0]["scopes"],
        json!(["custom:read", "custom:develop"])
    );
    assert_eq!(
        create["inputSchema"]["properties"]["authorize_draft"]["default"],
        false
    );
    assert_eq!(
        create["inputSchema"]["properties"]["authorize_draft"]["type"],
        "boolean"
    );
    assert!(!create["inputSchema"]["required"]
        .as_array()
        .unwrap()
        .contains(&json!("authorize_draft")));
    assert_eq!(
        tools
            .iter()
            .filter(|tool| tool["annotations"]["readOnlyHint"] == true)
            .count(),
        8
    );
    assert_eq!(
        send(&url, tool("create_task", task(), 3), &token)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    service.abort();
    daemon.shutdown().await;
}
