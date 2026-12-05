use super::*;
use crate::daemon::{Daemon, Store};
use crate::registry::ProjectEntry;
use warpforge_protocol::{AgentConfig, RunnerSettings};

const REPO: &str = "test/external-fixture";

struct Fixture {
    root: tempfile::TempDir,
    config: Arc<Config>,
    project: ProjectEntry,
}

impl Fixture {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().join("repo");
        crate::daemon::diff::testsupport::init_repo(&repo).await;
        crate::daemon::diff::testsupport::git(
            &repo,
            &[
                "remote",
                "add",
                "origin",
                &format!("https://github.com/{REPO}"),
            ],
        )
        .await;
        let repo = repo.canonicalize().unwrap();
        let request: CreateTask = serde_json::from_value(task()).unwrap();
        let fingerprint = request.fingerprint().unwrap();
        let config = Arc::new(
            serde_json::from_value(json!({
                "port": 8789, "resource": "https://wf.example/mcp",
                "issuer": "https://tenant.example/", "jwks": "https://tenant.example/jwks",
                "owner_subject": "auth0|owner", "repository": REPO, "project": "test",
                "project_path": repo, "base": "main", "approved_operation": "fixture",
                "approved_request_sha256": fingerprint,
            }))
            .unwrap(),
        );
        let project = ProjectEntry {
            name: "test".into(),
            path: repo.to_string_lossy().into(),
            added_at: "0".into(),
            port_range: None,
            port_range_override: None,
        };
        let fixture = Self {
            root,
            config,
            project,
        };
        let store = fixture.store();
        store
            .save_runner_settings(&RunnerSettings {
                project: "test".into(),
                max_concurrent: 2,
                min_free_gb: 10_000,
                ..RunnerSettings::defaults("test")
            })
            .unwrap();
        let agents: Vec<_> = ["codex", "claude"]
            .map(|id| AgentConfig {
                id: id.into(),
                display_name: id.into(),
                acp_command: "false".into(),
                enabled: true,
                models: vec![],
                last_model: None,
            })
            .into();
        store.save_agents(&agents).unwrap();
        fixture
    }

    fn store(&self) -> Store {
        Store::open_at(&self.root.path().join("fixture.db")).unwrap()
    }

    fn daemon(&self) -> DaemonHandle {
        Daemon::spawn(vec![self.project.clone()], Some(self.store()))
    }

    async fn listen(
        &self,
        daemon: &DaemonHandle,
    ) -> (String, tokio::task::JoinHandle<anyhow::Result<()>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = Arc::new(Server {
            config: self.config.clone(),
            auth: Auth::with_test_keys(),
            handle: daemon.clone(),
        });
        (
            format!("http://{addr}/mcp"),
            tokio::spawn(serve_state(listener, server)),
        )
    }
}

fn claims(scope: &str) -> Value {
    json!({
        "iss": "https://tenant.example/", "sub": "auth0|owner", "aud": "https://wf.example/mcp",
        "exp": chrono::Utc::now().timestamp() + 120, "scope": scope,
    })
}

fn tool(name: &str, args: Value, id: u64) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "method": "tools/call",
        "params": {"name": name, "arguments": args}})
}

fn task() -> Value {
    json!({
        "operation_key": "fixture", "repository": REPO, "base": "main", "title": "Fixture task",
        "instructions": "Change a local fixture", "workflow": "review-loop",
        "implementer": "codex", "reviewer": "claude", "authorize_draft": false,
    })
}

async fn send(url: &str, message: Value, token: &str) -> reqwest::Response {
    reqwest::Client::new()
        .post(url)
        .bearer_auth(token)
        .header("Accept", "application/json, text/event-stream")
        .json(&message)
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn oauth_rejects_bad_tokens_and_checks_each_operation_scope() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon).await;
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
    let expires = chrono::Utc::now().timestamp() - 1;
    for (field, invalid) in [
        ("iss", json!("https://other.example/")),
        ("sub", json!("someone")),
        ("aud", json!("https://paos.example/mcp")),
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
    let mut args = task();
    args["authorize_draft"] = true.into();
    let run = Auth::test_token(claims(&format!("{READ} {RUN}")));
    assert_eq!(
        send(&url, tool("create_task", args, 4), &run)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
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
async fn concurrent_retry_and_lost_response_keep_one_task_across_restart_and_cancellation() {
    let fixture = Fixture::new().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon).await;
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
    assert_eq!(fixture.store().load_runner_queue().unwrap().len(), 1);
    assert_eq!(fixture.store().load_tasks().unwrap().len(), 1);
    let mut different = task();
    different["instructions"] = json!("Another task");
    let replay: Value = send(&url, tool("create_task", different, 4), &token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(replay["result"]["isError"], true);
    let cancelled: Value = send(&url, tool("cancel_task", json!({"task_id": id}), 5), &token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(cancelled["result"]["structuredContent"]["task_id"], id);
    service.abort();
    daemon.shutdown().await;
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon).await;
    let restored: Value = send(&url, tool("create_task", task(), 10), &token)
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(restored["result"]["structuredContent"]["task_id"], id);
    assert_eq!(restored["result"]["structuredContent"]["replayed"], true);
    assert!(fixture.store().load_runner_queue().unwrap().is_empty());
    assert_eq!(fixture.store().load_tasks().unwrap().len(), 1);
    service.abort();
    daemon.shutdown().await;
}
