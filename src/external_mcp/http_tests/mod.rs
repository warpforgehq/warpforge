use super::*;
use crate::daemon::actor::runner::RunnerCommand;
use crate::daemon::{Command, Daemon, Store};
use crate::external_mcp::tasks::CreateTask;
use crate::registry::ProjectEntry;
use tokio::sync::oneshot;
use warpforge_protocol::{AgentConfig, RunnerSettings};

mod auth;
mod backlog;
mod barriers;
mod control;
mod delivery;
mod delivery_limit;
mod linked;
mod pause;
mod selection;
mod tasks;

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
        let workflows = repo.join(".warpforge/workflows");
        std::fs::create_dir_all(&workflows).unwrap();
        std::fs::write(
            workflows.join("codex-claude-review.yaml"),
            include_str!("../../../.warpforge/workflows/codex-claude-review.yaml"),
        )
        .unwrap();
        std::fs::write(
            workflows.join("claude-codex-review.yaml"),
            include_str!("../../../docs/external-mcp-workflows/claude-codex-review.yaml"),
        )
        .unwrap();
        let config = Arc::new(
            serde_json::from_value(json!({
                "port": 8789, "resource": "https://wf.example/mcp",
                "issuer": "https://tenant.example/", "jwks": "https://tenant.example/jwks",
                "owner_subject": "auth0|owner", "oauth_client_id": "pilot", "repository": REPO, "project": "test",
                "project_path": repo, "base": "main",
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

    /// Replace the approved workflow list, as the owner would in the config.
    fn with_workflows(mut self, workflows: &[&str]) -> Self {
        let mut config = (*self.config).clone();
        config.workflows = workflows.iter().map(|w| w.to_string()).collect();
        self.config = Arc::new(config);
        self
    }

    /// Give `agent` a cached model catalog and enable or disable it.
    fn set_agent(&self, agent: &str, enabled: bool, models: &[&str]) {
        let store = self.store();
        let mut agents = store.load_agents().unwrap();
        let entry = agents.iter_mut().find(|a| a.id == agent).unwrap();
        entry.enabled = enabled;
        entry.models = vec![warpforge_protocol::ConfigOption {
            id: "model".into(),
            name: "Model".into(),
            category: Some("model".into()),
            current_value: models.first().copied().unwrap_or_default().into(),
            options: models
                .iter()
                .map(|m| warpforge_protocol::ConfigChoice {
                    value: m.to_string(),
                    name: m.to_string(),
                })
                .collect(),
        }];
        store.save_agents(&agents).unwrap();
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
        read_only: bool,
    ) -> (String, tokio::task::JoinHandle<anyhow::Result<()>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = Arc::new(Server {
            config: self.config.clone(),
            auth: Auth::with_test_keys(),
            handle: daemon.clone(),
            read_only,
        });
        (
            format!("http://{addr}/mcp"),
            tokio::spawn(serve_state(listener, server)),
        )
    }
}

fn claims(scope: &str) -> Value {
    json!({
        "iss": "https://tenant.example/", "sub": "auth0|owner", "azp": "pilot", "aud": "https://wf.example/mcp",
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
        "instructions": "Change a local fixture", "workflow": "codex-claude-review",
        "implementer": "codex", "reviewer": "claude",
    })
}

fn delivered_run(task_id: &str) -> warpforge_protocol::ItemRun {
    warpforge_protocol::ItemRun {
        id: "fixture-run".into(),
        project: "test".into(),
        item_id: String::new(),
        item_number: 0,
        item_title: "Fixture task".into(),
        task_id: Some(task_id.into()),
        workflow: "codex-claude-review".into(),
        agent: "codex".into(),
        model: None,
        enqueued_at: 1,
        dispatched_at: 2,
        finished_at: Some(3),
        pr_opened_at: Some(3),
        merged_at: None,
        closed_at: None,
        rounds: 1,
        fix_rounds: 0,
        cost_usd: None,
        outcome: warpforge_protocol::ItemRunOutcome::Delivered,
        detail: None,
        pr_url: Some(format!("https://github.com/{REPO}/pull/42")),
        pr_number: Some(42),
        run_location: Some(warpforge_protocol::RunLocation::Worktree),
        deliver: true,
    }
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

async fn call(url: &str, token: &str, name: &str, args: Value) -> Value {
    let reply: Value = send(url, tool(name, args, 1), token)
        .await
        .json()
        .await
        .unwrap();
    reply["result"].clone()
}

fn other_project_item() -> warpforge_protocol::BacklogItem {
    warpforge_protocol::BacklogItem {
        id: "b_otherproject".into(),
        number: 1,
        project: "other".into(),
        title: "Other project item".into(),
        body: "untouched".into(),
        status: "todo".into(),
        priority: "low".into(),
        source: "local".into(),
        external_id: None,
        url: None,
        remote_status: None,
        assignee: None,
        created_at: 1,
        updated_at: 1,
        task_id: None,
    }
}

fn project_item(
    id: &str,
    number: u64,
    title: &str,
    status: &str,
) -> warpforge_protocol::BacklogItem {
    warpforge_protocol::BacklogItem {
        id: id.into(),
        number,
        project: "test".into(),
        title: title.into(),
        body: format!("Acceptance for {title}."),
        status: status.into(),
        priority: "high".into(),
        ..other_project_item()
    }
}

fn linked(key: &str, item_id: &str) -> Value {
    json!({
        "operation_key": key, "repository": REPO, "base": "main", "workflow": "codex-claude-review",
        "implementer": "codex", "reviewer": "claude", "backlog_item_id": item_id,
    })
}

fn error_text(result: &Value) -> String {
    assert_eq!(result["isError"], true, "{result}");
    result["content"][0]["text"].as_str().unwrap().to_string()
}

async fn native_enqueue(daemon: &DaemonHandle, item_id: &str, deliver: bool) {
    let (reply, result) = oneshot::channel();
    daemon
        .send(Command::Runner(RunnerCommand::Enqueue {
            project: "test".into(),
            item_ids: vec![item_id.into()],
            config: warpforge_protocol::FactoryConfig {
                workflow: Some("codex-claude-review".into()),
                agent: Some("codex".into()),
                run_location: warpforge_protocol::EntryRunLocation::Worktree,
                deliver,
                ..Default::default()
            },
            origin_task: None,
            reply,
        }))
        .await;
    let enqueued = result.await.unwrap().expect("native enqueue accepted");
    assert_eq!(enqueued.created.len(), 1, "{:?}", enqueued.skipped);
}

async fn runner_entries(daemon: &DaemonHandle) -> Vec<warpforge_protocol::RunnerEntry> {
    let (reply, result) = oneshot::channel();
    daemon
        .send(Command::Runner(RunnerCommand::Status {
            project: "test".into(),
            reply,
        }))
        .await;
    result.await.unwrap().unwrap().entries
}

/// What distinguishes one queued entry from another; everything else must match.
fn shape(entry: &warpforge_protocol::RunnerEntry) -> Value {
    let mut value = serde_json::to_value(entry).unwrap();
    for key in [
        "taskId",
        "itemId",
        "number",
        "title",
        "priority",
        "position",
        "enqueuedAt",
        "updatedAt",
    ] {
        value.as_object_mut().unwrap().remove(key);
    }
    value
}

/// A request for `workflow` with the given agents, under its own key.
fn pair(key: &str, workflow: &str, implementer: &str, reviewer: &str) -> Value {
    let mut request = task();
    request["operation_key"] = json!(key);
    request["workflow"] = json!(workflow);
    request["implementer"] = json!(implementer);
    request["reviewer"] = json!(reviewer);
    request
}

async fn create(url: &str, token: &str, request: Value) -> Value {
    call(url, token, "create_task", request).await
}
