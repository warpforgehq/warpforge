use super::*;

#[tokio::test]
async fn concurrent_retry_and_lost_response_keep_one_task_across_restart_and_cancellation() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let a = send(&url, tool("create_task", task(), 2), &token);
    let b = send(&url, tool("create_task", task(), 3), &token);
    let (a, b) = tokio::join!(a, b);
    let a: Value = a.json().await.unwrap();
    let b: Value = b.json().await.unwrap();
    let id = a["result"]["structuredContent"]["task_id"]
        .as_str()
        .unwrap_or_else(|| panic!("{a}"));
    assert_eq!(&b["result"]["structuredContent"]["task_id"], id);
    assert_ne!(
        a["result"]["structuredContent"]["replayed"],
        b["result"]["structuredContent"]["replayed"]
    );
    // The transport response can be lost without losing durable admission.
    // Send through the exact handler, discard the response body and retry.
    drop(send(&url, tool("create_task", task(), 11), &token).await);
    let subsequent: Value = send(&url, tool("create_task", task(), 12), &token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(subsequent["result"]["structuredContent"]["task_id"], id);
    let rows = fixture.store().load_runner_queue().unwrap();
    assert_eq!(rows.len(), 1);
    assert!(!rows[0].1.deliver);
    assert_eq!(rows[0].1.workflow.as_deref(), Some("codex-claude-review"));
    let created_task = fixture.store().load_tasks().unwrap().pop().unwrap();
    assert!(created_task.tags.iter().any(|tag| tag == "external-mcp"));
    let mut different = task();
    different["instructions"] = json!("Another task");
    let replay: Value = send(&url, tool("create_task", different, 4), &token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(replay["result"]["isError"], true);
    let read_token = Auth::test_token(claims(READ));
    let status: Value = send(
        &url,
        tool("get_task", json!({"task_id": id}), 5),
        &read_token,
    )
    .await
    .json()
    .await
    .unwrap();
    let status = &status["result"]["structuredContent"];
    assert_eq!(status["task_id"], id);
    assert_eq!(status["stage"], "queued");
    assert!(status.get("project_path").is_none());
    assert!(status.get("prompt").is_none());
    let listed: Value = send(&url, tool("list_tasks", json!({}), 6), &read_token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(
        listed["result"]["structuredContent"]["tasks"][0]["task_id"],
        id
    );
    let cancelled: Value = send(&url, tool("cancel_task", json!({"task_id": id}), 5), &token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(cancelled["result"]["structuredContent"]["task_id"], id);
    service.abort();
    daemon.shutdown().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let restored: Value = send(&url, tool("create_task", task(), 10), &token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(restored["result"]["structuredContent"]["task_id"], id);
    assert_eq!(restored["result"]["structuredContent"]["replayed"], true);
    assert!(fixture.store().load_runner_queue().unwrap().is_empty());
    assert!(fixture.store().load_tasks().unwrap().is_empty());
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn native_task_admission_does_not_block_factory_reads() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/mcp", listener.local_addr().unwrap());
    let state = Arc::new(Server {
        config: fixture.config.clone(),
        auth: Auth::with_test_keys(),
        handle: daemon.clone(),
        read_only: false,
    });
    let server = tokio::spawn(serve_state(listener, state));
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let pending = {
        let url = url.clone();
        let token = token.clone();
        tokio::spawn(async move { send(&url, tool("create_task", task(), 2), &token).await })
    };
    let admitted = pending.await.unwrap().json::<Value>().await.unwrap();
    assert_eq!(admitted["result"]["structuredContent"]["replayed"], false);
    assert_eq!(fixture.store().load_tasks().unwrap().len(), 1);
    server.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn owner_authorized_draft_delivery_sets_native_flag() {
    let fixture = Fixture::new().await;
    let mut request = task();
    request["authorize_draft"] = json!(true);
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let created: Value = send(&url, tool("create_task", request, 1), &token)
        .await
        .json()
        .await
        .unwrap();
    let id = created["result"]["structuredContent"]["task_id"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"));
    let store = fixture.store();
    let (_, entry) = store.load_runner_queue().unwrap().pop().unwrap();
    assert_eq!(entry.task_id, id);
    assert!(
        entry.deliver,
        "explicit owner approval reaches native Factory"
    );
    let operation = store.external_task(id).unwrap().unwrap();
    assert!(operation.authorize_draft);
    store.upsert_item_run(&delivered_run(id)).unwrap();
    drop(store);

    let status: Value = send(&url, tool("get_task", json!({"task_id": id}), 2), &token)
        .await
        .json()
        .await
        .unwrap();
    let status = &status["result"]["structuredContent"];
    assert_eq!(status["delivery_authorized"], true);
    assert_eq!(status["deliver"], true);
    assert_eq!(status["delivery_status"], "delivered");
    assert_eq!(status["draft_pr_number"], 42);
    assert_eq!(
        status["draft_pr_url"],
        format!("https://github.com/{REPO}/pull/42")
    );
    assert!(status.get("project_path").is_none());
    assert!(status.get("prompt").is_none());

    let listed: Value = send(&url, tool("list_tasks", json!({}), 3), &token)
        .await
        .json()
        .await
        .unwrap();
    let summary = &listed["result"]["structuredContent"]["tasks"][0];
    assert_eq!(summary["delivery_authorized"], true);
    assert_eq!(summary["delivery_status"], "delivered");
    assert_eq!(summary["draft_pr_url"], status["draft_pr_url"]);
    service.abort();
    daemon.shutdown().await;
}

#[tokio::test]
async fn local_only_external_entry_stays_disabled_after_restart() {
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
    service.abort();
    daemon.shutdown().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let status: Value = send(&url, tool("get_task", json!({"task_id": id}), 2), &token)
        .await
        .json()
        .await
        .unwrap();
    let snapshot = &status["result"]["structuredContent"];
    assert_eq!(snapshot["task_id"], id);
    assert_eq!(snapshot["deliver"], false);
    assert_eq!(snapshot["delivery_authorized"], false);
    assert_eq!(snapshot["delivery_status"], "not_requested");
    assert_eq!(snapshot["draft_pr_number"], Value::Null);
    assert_eq!(snapshot["draft_pr_url"], Value::Null);
    service.abort();
    daemon.shutdown().await;
    let rows = fixture.store().load_runner_queue().unwrap();
    assert_eq!(rows.len(), 1);
    assert!(!rows[0].1.deliver);
    assert_eq!(fixture.store().load_tasks().unwrap().len(), 1);
}

#[tokio::test]
async fn a_queued_task_says_which_native_limit_it_waits_for() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));
    let created = call(&url, &token, "create_task", task()).await;
    let task_id = created["structuredContent"]["task_id"].clone();

    // The fixture asks for more free disk than any machine has.
    let mut status = Value::Null;
    for _ in 0..80 {
        status = call(&url, &token, "get_task", json!({"task_id": task_id})).await
            ["structuredContent"]
            .clone();
        if status["blocked"] == true {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(status["blocked_reason"]["kind"], "disk", "{status}");
    assert_eq!(status["blocked_reason"]["min_free_gb"], 10_000);
    service.abort();
    daemon.shutdown().await;
}
