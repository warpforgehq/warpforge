use super::*;

#[tokio::test]
async fn linked_task_is_the_native_enqueue_of_its_item_with_and_without_draft_delivery() {
    for deliver in [false, true] {
        let fixture = Fixture::new().await;
        let store = fixture.store();
        store
            .upsert_backlog_item(&project_item("b_mcp", 1, "Linked through MCP", "todo"))
            .unwrap();
        store
            .upsert_backlog_item(&project_item("b_native", 2, "Linked natively", "todo"))
            .unwrap();
        drop(store);
        let daemon = fixture.daemon();
        let (url, service) = fixture.listen(&daemon, false).await;
        let token = Auth::test_token(claims(&format!("{READ} {RUN}")));

        let mut request = linked("link-1", "b_mcp");
        request["authorize_draft"] = json!(deliver);
        let created = call(&url, &token, "create_task", request.clone()).await;
        let created = &created["structuredContent"];
        let id = created["task_id"]
            .as_str()
            .unwrap_or_else(|| panic!("{created}"));
        assert_eq!(created["replayed"], false);
        native_enqueue(&daemon, "b_native", deliver).await;

        // Same task and entry as the native enqueue of another item.
        let tasks = daemon.tasks().await;
        let mine = tasks.iter().find(|task| task.id == id).unwrap();
        let native = tasks
            .iter()
            .find(|task| task.backlog_item_id.as_deref() == Some("b_native"))
            .unwrap();
        assert_eq!(mine.backlog_item_id.as_deref(), Some("b_mcp"));
        assert_eq!(mine.title, "Linked through MCP");
        assert_eq!(mine.agent, native.agent);
        assert_eq!(
            mine.tags
                .iter()
                .filter(|tag| *tag == "external-mcp")
                .count(),
            1
        );
        assert_eq!(
            mine.prompt,
            if deliver {
                crate::daemon::runner::with_preamble(&crate::daemon::runner::brief_body(
                    &project_item("b_mcp", 1, "Linked through MCP", "todo"),
                ))
            } else {
                crate::daemon::runner::brief_body(&project_item(
                    "b_mcp",
                    1,
                    "Linked through MCP",
                    "todo",
                ))
            }
        );
        assert_eq!(
            native.prompt.contains("[Factory run"),
            deliver,
            "native preamble follows deliver"
        );
        assert_eq!(mine.prompt.contains("[Factory run"), deliver);
        let entries = runner_entries(&daemon).await;
        assert_eq!(entries.len(), 2);
        let entry = entries.iter().find(|e| e.task_id == id).unwrap();
        let native_entry = entries.iter().find(|e| e.task_id == native.id).unwrap();
        assert_eq!(entry.item_id.as_deref(), Some("b_mcp"));
        assert_eq!(entry.deliver, deliver);
        assert_eq!(entry.number, 1);
        assert_eq!(entry.priority, "high");
        assert_eq!(shape(entry), shape(native_entry));

        // Nothing starts or changes at queue time: the native lifecycle moves
        // the item to in_progress only when the Factory dispatches it.
        let items = fixture.store();
        assert_eq!(
            items.get_backlog_item("b_mcp").unwrap().unwrap().status,
            "todo"
        );
        let operation = items.external_task(id).unwrap().unwrap();
        assert_eq!(operation.authorize_draft, deliver);
        drop(items);

        // Status reports the link and the delivery flag.
        let status = call(&url, &token, "get_task", json!({"task_id": id})).await;
        assert_eq!(status["structuredContent"]["backlog_item_id"], "b_mcp");
        assert_eq!(status["structuredContent"]["deliver"], deliver);
        assert_eq!(status["structuredContent"]["delivery_authorized"], deliver);

        // Idempotent retry; a different key cannot run the same item twice.
        let replay = call(&url, &token, "create_task", request.clone()).await;
        assert_eq!(replay["structuredContent"]["task_id"], id);
        assert_eq!(replay["structuredContent"]["replayed"], true);
        let mut other_key = request.clone();
        other_key["operation_key"] = json!("link-2");
        let duplicate = call(&url, &token, "create_task", other_key.clone()).await;
        assert!(error_text(&duplicate).contains("already has a Factory task"));
        // A key bound to one item cannot be reused for another.
        let mut rebound = request.clone();
        rebound["backlog_item_id"] = json!("b_native");
        assert!(
            error_text(&call(&url, &token, "create_task", rebound).await)
                .contains("already bound to different parameters")
        );
        let queued = fixture.store().load_runner_queue().unwrap();
        assert_eq!(queued.len(), 2, "one entry per item, no duplicate");
        assert_eq!(
            queued
                .iter()
                .filter(|(_, entry)| entry.item_id.as_deref() == Some("b_mcp"))
                .count(),
            1
        );

        // The entry survives a restart: still one task per item, still replayable.
        service.abort();
        daemon.shutdown().await;
        let daemon = fixture.daemon();
        let (url, service) = fixture.listen(&daemon, false).await;
        let replay = call(&url, &token, "create_task", request.clone()).await;
        assert_eq!(replay["structuredContent"]["task_id"], id);
        assert_eq!(replay["structuredContent"]["replayed"], true);
        let duplicate = call(&url, &token, "create_task", other_key.clone()).await;
        assert!(error_text(&duplicate).contains("already has a Factory task"));

        // Cancelling a queued task releases the item without touching its status.
        let cancelled = call(&url, &token, "cancel_task", json!({"task_id": id})).await;
        assert_eq!(cancelled["structuredContent"]["active"], false);
        assert_eq!(
            fixture
                .store()
                .get_backlog_item("b_mcp")
                .unwrap()
                .unwrap()
                .status,
            "todo"
        );
        let again = call(&url, &token, "create_task", other_key).await;
        assert_ne!(again["structuredContent"]["task_id"], id, "{again}");
        service.abort();
        daemon.shutdown().await;
    }
}

#[tokio::test]
async fn linked_task_refuses_foreign_missing_closed_or_already_started_items() {
    let fixture = Fixture::new().await;
    let store = fixture.store();
    store.upsert_backlog_item(&other_project_item()).unwrap();
    for (id, number, status) in [
        ("b_done", 1, "done"),
        ("b_cancelled", 2, "cancelled"),
        ("b_running", 3, "in_progress"),
        ("b_review", 4, "waiting"),
        ("b_ready", 5, "todo"),
    ] {
        store
            .upsert_backlog_item(&project_item(id, number, &format!("Item {id}"), status))
            .unwrap();
    }
    drop(store);
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let create = |key: &str, item: &str| {
        let (url, token, request) = (url.clone(), token.clone(), linked(key, item));
        async move { call(&url, &token, "create_task", request).await }
    };

    // Another project's item reads exactly like a missing one.
    for item in ["b_otherproject", "b_missing"] {
        assert_eq!(
            error_text(&create("k1", item).await),
            "backlog item not found"
        );
    }
    assert!(error_text(&create("k2", "b_done").await).contains("already done"));
    assert!(error_text(&create("k3", "b_cancelled").await).contains("already cancelled"));
    assert!(error_text(&create("k4", "b_running").await).contains("is in_progress"));
    assert!(error_text(&create("k5", "b_review").await).contains("is waiting"));
    assert!(fixture.store().load_runner_queue().unwrap().is_empty());
    assert!(fixture.store().load_tasks().unwrap().is_empty());

    // A refusal leaves nothing behind: once the item is ready the same key works.
    let mut reopened = project_item("b_running", 3, "Item b_running", "todo");
    reopened.updated_at = 5;
    fixture.store().upsert_backlog_item(&reopened).unwrap();
    let created = create("k4", "b_running").await;
    assert_eq!(created["structuredContent"]["replayed"], false, "{created}");

    // Linked requests take title and instructions from the item.
    let mut with_text = linked("k6", "b_ready");
    with_text["title"] = json!("My own title");
    assert!(
        error_text(&call(&url, &token, "create_task", with_text).await)
            .contains("takes its title and instructions from the item")
    );
    let mut with_instructions = linked("k6", "b_ready");
    with_instructions["instructions"] = json!("Do something else");
    assert!(
        error_text(&call(&url, &token, "create_task", with_instructions).await)
            .contains("takes its title and instructions from the item")
    );
    // The approved workflow, agents and repository still apply to linked tasks.
    for (field, value, expected) in [
        // Selectable now, but still checked against what the workflow runs.
        ("workflow", "review-loop", "reviews with codex, not claude"),
        ("implementer", "claude", "implements with codex, not claude"),
        ("repository", "x/y", "unapproved"),
        ("base", "dev", "unapproved"),
    ] {
        let mut request = linked("k7", "b_ready");
        request[field] = json!(value);
        assert!(
            error_text(&call(&url, &token, "create_task", request).await).contains(expected),
            "{field}"
        );
    }
    for bad in ["", "b ready", "b/ready", "../x"] {
        let reply = call(&url, &token, "create_task", linked("k8", bad)).await;
        assert!(
            error_text(&reply).contains("backlog_item_id")
                || error_text(&reply).contains("invalid"),
            "{bad}"
        );
    }
    // Unlinked requests still need a title and instructions.
    let mut bare = task();
    bare.as_object_mut().unwrap().remove("title");
    assert!(error_text(&call(&url, &token, "create_task", bare).await).contains("invalid"));
    let mut no_instructions = task();
    no_instructions
        .as_object_mut()
        .unwrap()
        .remove("instructions");
    assert!(
        error_text(&call(&url, &token, "create_task", no_instructions).await).contains("invalid")
    );
    // Read-only tokens still cannot queue anything, linked or not.
    let read_token = Auth::test_token(claims(READ));
    assert_eq!(
        send(
            &url,
            tool("create_task", linked("k9", "b_ready"), 9),
            &read_token
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(fixture.store().load_runner_queue().unwrap().len(), 1);
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn unlinked_requests_keep_their_shape_fingerprint_and_schema() {
    // The pre-change serialization, field for field: stored operation keys
    // must keep replaying after the upgrade.
    let request: CreateTask = serde_json::from_value(task()).unwrap();
    let old = r#"{"operation_key":"fixture","repository":"test/external-fixture","base":"main","title":"Fixture task","instructions":"Change a local fixture","workflow":"codex-claude-review","implementer":"codex","reviewer":"claude","authorize_draft":false}"#;
    assert_eq!(serde_json::to_string(&request).unwrap(), old);
    assert_eq!(
        request.fingerprint().unwrap(),
        format!(
            "{:x}",
            <sha2::Sha256 as sha2::Digest>::digest(old.as_bytes())
        )
    );
    // An unlinked task is unchanged: no item, the caller's title and instructions.
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let created = call(&url, &token, "create_task", task()).await;
    let id = created["structuredContent"]["task_id"].as_str().unwrap();
    let stored = daemon
        .tasks()
        .await
        .into_iter()
        .find(|t| t.id == id)
        .unwrap();
    assert_eq!(stored.backlog_item_id, None);
    assert_eq!(stored.title, "Fixture task");
    assert_eq!(stored.prompt, "Change a local fixture");
    let status = call(&url, &token, "get_task", json!({"task_id": id})).await;
    assert!(status["structuredContent"]["backlog_item_id"].is_null());
    // The catalog offers the field and no longer demands title and instructions.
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
    let schema = &create["inputSchema"];
    assert_eq!(schema["properties"]["backlog_item_id"]["type"], "string");
    let required: Vec<_> = schema["required"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert!(!required.contains(&"title") && !required.contains(&"instructions"));
    assert!(required.contains(&"operation_key") && required.contains(&"workflow"));
    service.abort();
    daemon.shutdown().await;
}
