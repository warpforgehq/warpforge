use super::*;

#[tokio::test]
async fn backlog_crud_is_idempotent_project_scoped_and_starts_no_agents() {
    let fixture = Fixture::new().await;
    fixture
        .store()
        .upsert_backlog_item(&other_project_item())
        .unwrap();
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let read_token = Auth::test_token(claims(READ));

    // Write tools need both scopes; read tools need only the read scope.
    for write in [
        tool("create_backlog_task", json!({"title": "X"}), 1),
        tool(
            "update_backlog_task",
            json!({"item_id": "b_x", "status": "done"}),
            2,
        ),
    ] {
        assert_eq!(
            send(&url, write, &read_token).await.status(),
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(
        call(&url, &read_token, "list_backlog_tasks", json!({})).await["structuredContent"]
            ["total"],
        0
    );

    // Concurrent and repeated creates leave one item.
    let create = json!({
        "title": "LC-01 Realistic Character POC", "body": "Acceptance: rigged character.",
        "priority": "urgent",
    });
    let (a, b) = tokio::join!(
        call(&url, &token, "create_backlog_task", create.clone()),
        call(&url, &token, "create_backlog_task", create.clone()),
    );
    let (a, b) = (&a["structuredContent"], &b["structuredContent"]);
    assert_eq!(a["item"]["item_id"], b["item"]["item_id"]);
    assert_eq!(
        [
            a["replayed"].as_bool().unwrap(),
            b["replayed"].as_bool().unwrap()
        ]
        .iter()
        .filter(|replayed| **replayed)
        .count(),
        1
    );
    assert_eq!(a["item"]["status"], "todo");
    assert_eq!(a["item"]["priority"], "urgent");
    let id = a["item"]["item_id"].as_str().unwrap().to_string();
    let replay = call(&url, &token, "create_backlog_task", create).await;
    assert_eq!(replay["structuredContent"]["replayed"], true);
    let changed = call(
        &url,
        &token,
        "create_backlog_task",
        json!({"title": " lc-01 realistic character poc ", "body": "different"}),
    )
    .await;
    assert_eq!(changed["isError"], true);

    // Items of this project appear in number order; the other project's do not.
    let second = call(
        &url,
        &token,
        "create_backlog_task",
        json!({"title": "LC-02 Motion capture", "priority": "high", "status": "waiting"}),
    )
    .await;
    assert_eq!(second["structuredContent"]["item"]["number"], 2);
    let list =
        call(&url, &read_token, "list_backlog_tasks", json!({})).await["structuredContent"].clone();
    assert_eq!(list["total"], 2);
    assert_eq!(list["items"][0]["item_id"], id);
    let filtered = call(
        &url,
        &token,
        "list_backlog_tasks",
        json!({"priority": "high"}),
    )
    .await;
    assert_eq!(filtered["structuredContent"]["total"], 1);

    // Read, update and reject bad input.
    let got = call(
        &url,
        &read_token,
        "get_backlog_task",
        json!({"item_id": id}),
    )
    .await;
    assert_eq!(
        got["structuredContent"]["item"]["title"],
        "LC-01 Realistic Character POC"
    );
    let updated = call(
        &url,
        &token,
        "update_backlog_task",
        json!({"item_id": id, "priority": "high", "body": "Acceptance: updated."}),
    )
    .await;
    assert_eq!(updated["structuredContent"]["item"]["priority"], "high");
    assert_eq!(
        updated["structuredContent"]["item"]["title"],
        "LC-01 Realistic Character POC"
    );
    for (name, args) in [
        (
            "update_backlog_task",
            json!({"item_id": id, "status": "started"}),
        ),
        ("update_backlog_task", json!({"item_id": id})),
        (
            "update_backlog_task",
            json!({"item_id": id, "project": "other", "status": "done"}),
        ),
        (
            "update_backlog_task",
            json!({"item_id": id, "title": "LC-02 motion capture"}),
        ),
        (
            "create_backlog_task",
            json!({"title": "Y", "project": "other"}),
        ),
        (
            "create_backlog_task",
            json!({"title": "Y", "priority": "critical"}),
        ),
        ("create_backlog_task", json!({"title": "bad\ntitle"})),
        ("create_backlog_task", json!({"title": "  "})),
        ("list_backlog_tasks", json!({"page_size": 101})),
        ("get_backlog_task", json!({"item_id": "../etc"})),
    ] {
        assert_eq!(
            call(&url, &token, name, args.clone()).await["isError"],
            true,
            "{name} {args}"
        );
    }

    // Another project's item is neither readable nor changeable.
    for (name, args) in [
        ("get_backlog_task", json!({"item_id": "b_otherproject"})),
        (
            "update_backlog_task",
            json!({"item_id": "b_otherproject", "status": "done", "title": "Hijacked"}),
        ),
        ("get_backlog_task", json!({"item_id": "b_missing"})),
    ] {
        let reply = call(&url, &token, name, args).await;
        assert_eq!(reply["isError"], true);
        assert_eq!(reply["content"][0]["text"], "backlog item not found");
    }
    let untouched = fixture
        .store()
        .get_backlog_item("b_otherproject")
        .unwrap()
        .unwrap();
    assert_eq!(untouched, other_project_item());

    // No Factory task, queue entry or operation was created along the way.
    assert!(fixture.store().load_tasks().unwrap().is_empty());
    let tasks = call(&url, &read_token, "list_tasks", json!({})).await;
    assert_eq!(tasks["structuredContent"]["tasks"], json!([]));
    assert_eq!(fixture.store().external_tasks("test").unwrap().len(), 0);
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn read_only_listener_offers_only_backlog_reads() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, true).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let tools = call(&url, &token, "health", json!({})).await;
    assert_eq!(tools["structuredContent"]["status"], "ok");
    let reply: Value = send(
        &url,
        json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
        &token,
    )
    .await
    .json()
    .await
    .unwrap();
    let names: Vec<_> = reply["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_string())
        .collect();
    assert!(names.contains(&"list_backlog_tasks".into()));
    assert!(names.contains(&"get_backlog_task".into()));
    assert!(!names.contains(&"create_backlog_task".into()));
    assert!(!names.contains(&"update_backlog_task".into()));
    assert_eq!(
        send(
            &url,
            tool("create_backlog_task", json!({"title": "X"}), 2),
            &token
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    service.abort();
    daemon.shutdown().await;
}
