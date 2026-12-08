//! Owner control over a running stage, end to end: HTTP, the real daemon and
//! workflow in a real worktree, and a scripted agent process.

use super::*;

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

struct Live {
    fixture: Fixture,
    daemon: DaemonHandle,
    service: tokio::task::JoinHandle<anyhow::Result<()>>,
    url: String,
    token: String,
    task_id: String,
}

impl Live {
    /// A native workflow whose implementer blocks on a permission request and
    /// whose reviewer asks for changes.
    async fn start(kind: &str) -> Self {
        let fixture = Fixture::new().await;
        let root = fixture.root.path();
        // A task worktree needs a commit to branch from.
        let repo = root.join("repo");
        std::fs::write(repo.join("README.md"), "fixture\n").unwrap();
        for args in [
            &["add", "README.md"][..],
            &["-c", "commit.gpgsign=false", "commit", "-qm", "start"],
            &["branch", "-M", "main"],
        ] {
            crate::daemon::diff::testsupport::git(&repo, args).await;
        }
        let store = fixture.store();
        let mut agents = store.load_agents().unwrap();
        for agent in &mut agents {
            agent.acp_command = if agent.id == "codex" {
                format!(
                    "node {FIXTURES}/mock-acp-owner.mjs {} {kind}",
                    root.join("agent.log").display()
                )
            } else {
                format!(
                    "node {FIXTURES}/mock-acp-workflow.mjs {} reject",
                    root.join("review.state").display()
                )
            };
        }
        store.save_agents(&agents).unwrap();
        let daemon = fixture.daemon();
        let (tx, rx) = tokio::sync::oneshot::channel();
        daemon
            .send(crate::daemon::Command::CreateWorkflowTask {
                project: "test".into(),
                prompt: "import the scene".into(),
                agent: "codex".into(),
                tags: vec![crate::external_mcp::tasks::TAG.into()],
                worktree: true,
                worktree_base: Default::default(),
                workflow: "codex-claude-review".into(),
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
        let (url, service) = fixture.listen(&daemon, false).await;
        let live = Self {
            fixture,
            daemon,
            service,
            url,
            token: Auth::test_token(claims(&format!("{READ} {RUN}"))),
            task_id,
        };
        live.approve_repository(REPO);
        live
    }

    /// Record the task as this integration's, in `repository`.
    fn approve_repository(&self, repository: &str) {
        let operation = json!({
            "key": "owner-control", "fingerprint": "test", "task_id": self.task_id,
            "repository": repository, "project": "test",
            "project_path": self.fixture.config.project_path, "base": "main",
            "authorize_draft": false
        });
        rusqlite::Connection::open(self.fixture.root.path().join("fixture.db"))
            .unwrap()
            .execute(
                "INSERT OR REPLACE INTO external_mcp_operations (operation_key, task_id, project, operation_json) VALUES ('owner-control', ?1, 'test', ?2)",
                rusqlite::params![self.task_id, operation.to_string()],
            )
            .unwrap();
    }

    async fn call(&self, name: &str, args: Value) -> Value {
        call(&self.url, &self.token, name, args).await
    }

    async fn ok(&self, name: &str, args: Value) -> Value {
        let result = self.call(name, args).await;
        assert_ne!(result["isError"], true, "{name}: {result}");
        result["structuredContent"].clone()
    }

    async fn refused(&self, name: &str, args: Value) -> String {
        error_text(&self.call(name, args).await)
    }

    async fn status(&self) -> Value {
        self.ok("get_task", json!({ "task_id": self.task_id }))
            .await
    }

    /// Poll `get_task` until `ready` accepts it.
    async fn until(&self, ready: impl Fn(&Value) -> bool) -> Value {
        let mut last = Value::Null;
        for _ in 0..400 {
            last = self.status().await;
            if ready(&last) {
                return last;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("task never reached the expected state: {last}");
    }

    async fn waiting_permission(&self) -> (Value, String, String, String) {
        let status = self
            .until(|status| status["activity"] == "waiting_permission")
            .await;
        let session = &status["sessions"][0];
        let field = |value: &Value| value.as_str().unwrap().to_string();
        let ids = (
            field(&session["session_id"]),
            field(&session["turn_id"]),
            field(&session["pending_permissions"][0]["request_id"]),
        );
        (status, ids.0, ids.1, ids.2)
    }

    /// What the agent process was told, in order.
    fn agent_log(&self) -> Vec<Value> {
        std::fs::read_to_string(self.fixture.root.path().join("agent.log"))
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect()
    }

    async fn logged(&self, event: &str) -> Value {
        for _ in 0..400 {
            if let Some(entry) = self.agent_log().into_iter().find(|e| e["event"] == event) {
                return entry;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("agent never logged {event}: {:?}", self.agent_log());
    }

    async fn stop(self) {
        self.service.abort();
        self.daemon.shutdown().await;
    }
}

#[tokio::test]
async fn a_permission_wait_is_visible_and_only_its_current_request_can_be_answered() {
    let live = Live::start("mcp").await;
    let (status, session, _, request) = live.waiting_permission().await;
    // The blind spot: the pipeline reports running and asks nothing.
    assert_eq!(status["status"], "running", "{status}");
    assert!(status["waiting_reason"].is_null() && status["barrier_id"].is_null());
    let pending = &status["sessions"][0]["pending_permissions"][0];
    assert_eq!(status["sessions"][0]["state"], "waiting_permission");
    assert_eq!(pending["tool"], "cua_repl: js", "{pending}");
    assert!(pending["details"].as_str().unwrap().contains("Blender"));
    assert_eq!(pending["details_complete"], true);
    assert_eq!(pending["choices"], json!(["allow", "deny"]));
    let listed = live.ok("list_tasks", json!({})).await;
    assert_eq!(listed["tasks"][0]["activity"], "waiting_permission");

    let answer = |task: &str, session: &str, request: &str, decision: &str| json!({"task_id": task, "session_id": session, "request_id": request, "decision": decision});
    let task = live.task_id.clone();
    assert!(live
        .refused(
            "respond_to_permission",
            answer(&task, &task, &request, "allow")
        )
        .await
        .contains("not running a stage"));
    assert!(live
        .refused(
            "respond_to_permission",
            answer("t_other", &session, &request, "allow")
        )
        .await
        .contains("external task not found"));
    assert!(live
        .refused(
            "respond_to_permission",
            answer(&task, &session, "stale:1:2", "allow")
        )
        .await
        .contains("not pending"));
    assert!(live
        .refused(
            "respond_to_permission",
            answer(&task, &session, &request, "allow_always")
        )
        .await
        .contains("invalid permission response"));
    let read_only = Auth::test_token(claims(READ));
    let attempt = tool(
        "respond_to_permission",
        answer(&task, &session, &request, "allow"),
        1,
    );
    assert_eq!(
        send(&live.url, attempt.clone(), &read_only).await.status(),
        StatusCode::FORBIDDEN
    );
    let mut stranger = claims(&format!("{READ} {RUN}"));
    stranger["sub"] = json!("auth0|someone-else");
    assert_eq!(
        send(&live.url, attempt, &Auth::test_token(stranger))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    live.approve_repository("other/repository");
    assert!(live
        .refused(
            "respond_to_permission",
            answer(&task, &session, &request, "allow")
        )
        .await
        .contains("external task not found"));
    assert!(live
        .refused("get_task_output", json!({ "task_id": task }))
        .await
        .contains("external task not found"));
    live.approve_repository(REPO);
    assert!(
        live.agent_log().iter().all(|e| e["event"] != "permission"),
        "no refused call may reach the agent"
    );

    let applied = live
        .ok(
            "respond_to_permission",
            answer(&task, &session, &request, "allow"),
        )
        .await;
    assert_eq!(applied["applied"], true);
    let heard = live.logged("permission").await;
    assert_eq!(heard["outcome"]["optionId"], "opt-allow", "one-time only");
    assert!(live
        .refused(
            "respond_to_permission",
            answer(&task, &session, &request, "deny")
        )
        .await
        .contains("not pending"));
    live.until(|status| status["activity"] == "turn_running")
        .await;
    live.stop().await;
}

#[tokio::test]
async fn a_codex_command_approval_can_be_denied_but_not_allowed_from_outside() {
    let live = Live::start("command").await;
    let (status, session, _, request) = live.waiting_permission().await;
    let pending = &status["sessions"][0]["pending_permissions"][0];
    assert_eq!(pending["choices"], json!(["deny"]), "{pending}");
    assert!(pending["limitation"].as_str().unwrap().contains("sandbox"));
    assert!(pending["details"]
        .as_str()
        .unwrap()
        .contains("rm -rf build"));
    let answer = |decision: &str| json!({"task_id": live.task_id, "session_id": session, "request_id": request, "decision": decision});
    assert!(live
        .refused("respond_to_permission", answer("allow"))
        .await
        .contains("`allow` is not available"));
    live.ok("respond_to_permission", answer("deny")).await;
    let heard = live.logged("permission").await;
    assert_eq!(heard["outcome"]["optionId"], "opt-deny");
    live.stop().await;
}

#[tokio::test]
async fn queued_and_send_now_messages_reach_the_same_session_and_only_cut_the_turn() {
    let live = Live::start("mcp").await;
    let (_, session, turn, request) = live.waiting_permission().await;
    let message = |turn: &str, mode: &str, text: &str, authorized: bool| {
        json!({
            "task_id": live.task_id, "session_id": session, "turn_id": turn,
            "mode": mode, "message": text, "owner_authorized_interrupt": authorized
        })
    };

    let queued = live
        .ok(
            "send_session_message",
            message(&turn, "queue", "first note", false),
        )
        .await;
    assert_eq!(queued["already_queued"], false);
    assert_eq!(queued["unanswered_permissions"], json!([request]));
    let status = live
        .until(|status| status["sessions"][0]["queued_messages"][0].is_object())
        .await;
    assert_eq!(
        status["sessions"][0]["queued_messages"][0]["preview"],
        "first note"
    );
    let again = live
        .ok(
            "send_session_message",
            message(&turn, "queue", "first note", false),
        )
        .await;
    assert_eq!(again["already_queued"], true);

    assert!(live
        .refused(
            "send_session_message",
            message(&turn, "send_now", "x", false)
        )
        .await
        .contains("owner_authorized_interrupt"));
    assert!(live
        .refused(
            "send_session_message",
            message("t:0:9", "send_now", "x", true)
        )
        .await
        .contains("another turn"));
    // The daemon's model probe runs the same mock and cancels its own session,
    // so only the process that took the prompt counts.
    let first_pid = live.logged("prompt").await["pid"].clone();
    let cancelled = |e: &Value| e["event"] == "cancel" && e["pid"] == first_pid;
    assert!(
        !live.agent_log().iter().any(cancelled),
        "queueing and refused calls interrupt nothing"
    );

    live.ok(
        "send_session_message",
        message(&turn, "send_now", "finalize the report", true),
    )
    .await;
    for _ in 0..400 {
        if live.agent_log().iter().any(cancelled) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(live.agent_log().iter().any(cancelled), "the turn was cut");
    // The interrupted turn does not advance the pipeline; the turn carrying
    // the owner's words does, to review and then to the repair stage.
    let status = live
        .until(|status| {
            status["sessions"][0]["stage"] == "fix" && status["activity"] == "waiting_permission"
        })
        .await;
    assert_eq!(status["review"], "request_changes", "{status}");
    let log = live.agent_log();
    let delivered = log
        .iter()
        .find(|e| e["event"] == "prompt" && e["n"] == 2)
        .unwrap();
    assert_eq!(
        delivered["pid"], first_pid,
        "same agent process and session"
    );
    let body = delivered["text"].as_str().unwrap();
    assert!(
        body.contains("first note") && body.contains("finalize the report"),
        "{body}"
    );
    assert_eq!(body.matches("first note").count(), 1);
    assert!(
        log.iter().all(|e| e["event"] != "permission"),
        "interrupting never answers the pending request"
    );
    assert!(live
        .refused(
            "send_session_message",
            message(&turn, "queue", "late", false)
        )
        .await
        .contains("not running a stage"));
    assert!(live
        .refused(
            "respond_to_permission",
            json!({"task_id": live.task_id, "session_id": session, "request_id": request, "decision": "allow"})
        )
        .await
        .contains("not running a stage"));

    let output = live
        .ok("get_task_output", json!({ "task_id": live.task_id }))
        .await;
    let summary = &output["reports"]["implementer_summary"];
    assert_eq!(summary["status"], "available", "{output}");
    assert!(summary["text"].as_str().unwrap().contains("FOLLOW-UP-DONE"));
    assert_eq!(output["reports"]["plan"]["status"], "empty");
    assert_eq!(output["review"]["verdict"], "request_changes");
    assert_eq!(
        output["review"]["open_findings"][0]["description"],
        "bug here"
    );
    assert_eq!(output["preview"]["status"], "unavailable");
    let progress = &output["progress"]["sessions"][0];
    assert_eq!(progress["stage"], "fix");
    let said = progress["output"]["text"].as_str().unwrap();
    assert!(
        said.contains("Imported the scene") && said.contains("[REDACTED]"),
        "{said}"
    );
    let everything = output.to_string();
    for leak in ["hunter2", "hidden-place", "abc123"] {
        assert!(!everything.contains(leak), "{leak} leaked: {everything}");
    }

    let files = output["changes"]["files"].as_array().unwrap();
    let file = |path: &str| files.iter().find(|f| f["path"] == path).unwrap();
    assert_eq!(file("artifacts/scene.blend")["size_bytes"], 6);
    assert_eq!(file("link-out")["symlink"], true);
    assert_eq!(output["changes"]["status"], "available");

    let diff = |path: &str| json!({"task_id": live.task_id, "diff_path": path});
    let notes = live.ok("get_task_output", diff("notes.txt")).await;
    assert_eq!(notes["diff"]["status"], "available");
    assert_eq!(notes["diff"]["redacted"], true);
    assert!(!notes["diff"].to_string().contains("abc123"));
    assert!(!notes["diff"].to_string().contains("/Users/someone"));
    for withheld in [".env", "link-out", "artifacts/scene.blend"] {
        let shown = live.ok("get_task_output", diff(withheld)).await;
        assert_eq!(
            shown["diff"]["status"], "unavailable",
            "{withheld}: {shown}"
        );
        assert!(!shown["diff"].to_string().contains("visible-value"));
        assert!(!shown["diff"].to_string().contains("localhost"));
    }
    for outside in ["../agent.log", "/etc/hosts", "README.md"] {
        assert!(live
            .refused("get_task_output", diff(outside))
            .await
            .contains("not a changed file"));
    }

    // Stopping keeps the worktree and what is in it.
    let worktree = live
        .daemon
        .tasks()
        .await
        .into_iter()
        .find(|task| task.id == live.task_id)
        .and_then(|task| task.worktree)
        .unwrap();
    assert!(std::path::Path::new(&worktree)
        .join("artifacts/scene.blend")
        .exists());
    live.stop().await;
}
