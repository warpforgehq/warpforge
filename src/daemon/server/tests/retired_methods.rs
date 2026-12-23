//! Requests from clients older than the removal of the planner pipeline.

use super::*;
use crate::daemon::{Daemon, Store};
use std::time::Duration;
use tokio::time::timeout;

#[tokio::test]
async fn retired_orchestrate_requests_are_refused_and_create_nothing() {
    let store = Store::open_at(std::path::Path::new(":memory:")).ok();
    let handle = Daemon::spawn(Vec::new(), store);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(run(listener, handle.clone(), String::new()));
    let (mut ws, _) = tokio_tungstenite::connect_async(&format!("ws://{addr}"))
        .await
        .unwrap();
    let config = json!({ "plannerAgent": "claude", "workerPool": [],
                         "reviewerPool": [], "worktreesEnabled": true });
    let requests = [
        (
            "orchestrate.start",
            json!({ "project": "demo", "goal": "ship" }),
        ),
        ("orchestrate.list", json!({})),
        ("orchestrate.cancel", json!({ "graph_id": "g_1" })),
        ("orchestrate.getConfig", json!({})),
        ("orchestrate.saveConfig", json!({ "config": config })),
        (
            "orchestrator.readInbox",
            json!({ "parent_task_id": "t_lead" }),
        ),
    ];

    for (id, (method, params)) in requests.into_iter().enumerate() {
        let frame = json!({ "id": id, "method": method, "params": params });
        ws.send(Message::Text(frame.to_string())).await.unwrap();
        let reply = timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("a reply")
            .unwrap()
            .unwrap();
        let reply: serde_json::Value = serde_json::from_str(reply.to_text().unwrap()).unwrap();
        assert_eq!(reply["id"], id, "{method}");
        if method.starts_with("orchestrate.") {
            assert_eq!(reply["error"]["code"], "invalid_request", "{method}");
        } else {
            assert_eq!(reply["result"]["results"], json!([]), "{method}");
        }
    }
    assert!(handle.tasks().await.is_empty());
    handle.shutdown().await;
}
