//! The `Event` enum (daemon → client broadcasts) and the `Snapshot` a client
//! receives when it subscribes.
//!
//! This enum must stay exhaustive in one file; the payload types its variants
//! carry live in the topic modules beside this one.

use crate::{
    AccountInfo, AgentAccountLimits, AgentBrokenInstall, AgentConfig, Automation, AutomationRun,
    Channel, DetectedAgent, ItemRun, KeeperFinding, KeeperLoopState, KeeperRun, PeerMessage,
    PortForwardInfo, PortForwardStatus, PortRangeSource, PortWarning, ProjectConfigState,
    RunnerStatus, ServiceInfo, ServiceStatus, SessionUpdate, Smith, TaskInfo, TaskKeepers,
    TaskPullRequest, TerminalInfo, TerminalScreen,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum Event {
    #[serde(rename = "settings.changed")]
    SettingsChanged {},
    #[serde(rename = "system.pathChanged")]
    PathChanged { reason: Option<String> },
    /// Full state snapshot, sent as the reply-adjacent first event after
    /// `state.subscribe` and again after daemon-side recovery.
    #[serde(rename = "state.snapshot")]
    Snapshot(Snapshot),

    #[serde(rename = "project.added")]
    ProjectAdded(ProjectInfo),
    #[serde(rename = "project.removed")]
    ProjectRemoved { name: String },
    /// A registered project's .warpforge.yaml changed. Replaces only the
    /// config-derived slice of client state; task/session history is untouched.
    #[serde(rename = "project.configChanged")]
    ProjectConfigChanged(ProjectConfigState),
    #[serde(rename = "spaces.changed")]
    SpacesChanged(Vec<crate::Space>),

    #[serde(rename = "agentLimits.updated")]
    AgentLimitsUpdated { accounts: Vec<AgentAccountLimits> },

    #[serde(rename = "service.status")]
    ServiceStatus {
        project: String,
        service: String,
        status: ServiceStatus,
        allocated_port: u16,
        #[serde(
            default,
            rename = "needsRestart",
            skip_serializing_if = "std::ops::Not::not"
        )]
        needs_restart: bool,
    },
    #[serde(rename = "service.portWarning")]
    ServicePortWarning {
        project: String,
        service: String,
        port_warning: Option<PortWarning>,
    },
    #[serde(rename = "service.log")]
    ServiceLog {
        project: String,
        service: String,
        /// Monotonic per-service sequence number so clients can detect gaps
        /// and backfill via `service.logs`.
        seq: u64,
        line: String,
    },

    #[serde(rename = "portforward.status")]
    PortForwardStatus {
        project: String,
        name: String,
        status: PortForwardStatus,
    },
    #[serde(rename = "portforward.log")]
    PortForwardLog {
        project: String,
        name: String,
        seq: u64,
        line: String,
    },

    #[serde(rename = "task.created")]
    TaskCreated(TaskInfo),
    #[serde(rename = "task.updated")]
    TaskUpdated(TaskInfo),
    /// A task was deleted; clients should drop it from all views.
    #[serde(rename = "task.removed")]
    TaskRemoved { id: String },
    /// A worktree task's pull request appeared, changed state or checks, or
    /// went away (`pull_request: null`).
    /// Folders under a root a client watches (`fs.watch`) changed on disk.
    /// `dirs` are relative to `root` ("" is the root itself); `index_changed`
    /// means a visible path was created, removed or renamed; `rescan` means
    /// every listing under the root is suspect; `degraded` means the watcher
    /// could not cover the root and the client should poll instead.
    #[serde(rename = "fs.changed")]
    FsChanged {
        root: String,
        dirs: Vec<String>,
        index_changed: bool,
        rescan: bool,
        degraded: bool,
    },

    #[serde(rename = "task.pullRequest")]
    TaskPullRequest {
        task_id: String,
        pull_request: Option<TaskPullRequest>,
    },

    /// A task's keeper switches, loops, owned branch or hold reason changed.
    #[serde(rename = "task.keeperSwitches")]
    TaskKeeperSwitches {
        task_id: String,
        switches: TaskKeepers,
    },

    /// A keeper's run on a task started, changed or finished; `findings` are
    /// that run's.
    #[serde(rename = "task.keeper")]
    TaskKeeper {
        task_id: String,
        keeper_id: String,
        run: KeeperRun,
        findings: Vec<KeeperFinding>,
        /// The keeper's fix loop on the task.
        #[serde(default)]
        state: KeeperLoopState,
    },

    /// An automation was created or changed — including the scheduler moving
    /// `nextRunAt`, which is what keeps the "Next run" column live.
    #[serde(rename = "automation.updated")]
    AutomationUpdated(Automation),
    #[serde(rename = "automation.removed")]
    AutomationRemoved { id: String },
    /// A run row was written or its status changed.
    #[serde(rename = "automation.runUpdated")]
    AutomationRunUpdated(AutomationRun),

    /// A project's runner changed: settings, queue or an entry's state.
    #[serde(rename = "runner.updated")]
    RunnerUpdated(RunnerStatus),
    /// A runner attempt was written or its outcome changed.
    #[serde(rename = "runner.runUpdated")]
    RunnerRunUpdated(ItemRun),

    /// A peer message record was written or its status changed.
    #[serde(rename = "peer.messageUpdated")]
    PeerMessageUpdated(PeerMessage),

    /// A Smith was created or changed (ADR 0027).
    #[serde(rename = "smith.updated")]
    SmithUpdated(Smith),
    #[serde(rename = "smith.removed")]
    SmithRemoved { id: String },

    /// A named channel was created, renamed or its members changed.
    #[serde(rename = "channel.updated")]
    ChannelUpdated(Channel),
    #[serde(rename = "channel.removed")]
    ChannelRemoved { id: String },

    /// Structured ACP session update for a task: tool calls, agent text,
    /// file edits, permission requests. Mirrors ACP `session/update`.
    #[serde(rename = "session.update")]
    SessionUpdate {
        task_id: String,
        update: SessionUpdate,
    },

    /// Session transcripts of finished tasks older than the retention window
    /// were removed. `updates` counts the deleted rows; emitted only when
    /// something was actually deleted.
    #[serde(rename = "history.pruned")]
    HistoryPruned { updates: u64 },

    /// The retention sweep settled and/or deleted tasks. `settled` counts
    /// ignored diff-less waiting tasks moved to closed (reversible),
    /// `expired` counts untouched closed tasks deleted outright, `kept`
    /// counts closed tasks that still hold unmerged changes and were kept.
    #[serde(rename = "history.swept")]
    HistorySwept {
        settled: u64,
        expired: u64,
        kept: u64,
    },

    /// Daemon detected installed agents on first start; no agents configured
    /// yet. Frontend should show the setup wizard.
    #[serde(rename = "agents.setup_needed")]
    AgentsSetupNeeded { detected: Vec<DetectedAgent> },

    /// Agent registry updated (after setup wizard or settings change).
    #[serde(rename = "agents.updated")]
    AgentsUpdated { agents: Vec<AgentConfig> },

    /// A background probe or session start changed whether an agent's install
    /// looks broken. `broken` is `None` once it recovers; always present (not
    /// omitted when `None`) so a client can tell "recovered" from "no change".
    #[serde(rename = "agents.healthUpdated")]
    AgentHealthUpdated {
        id: String,
        broken: Option<AgentBrokenInstall>,
    },

    /// Account list or active selection changed.
    #[serde(rename = "accounts.updated")]
    AccountsUpdated { accounts: Vec<AccountInfo> },

    /// Terminal (PTY) screen changed. Carries the rendered screen contents,
    /// not raw bytes — every client sees the same vt100 state.
    #[serde(rename = "terminal.screen")]
    TerminalScreen {
        terminal_id: String,
        screen: TerminalScreen,
    },
    /// A new terminal was spawned. Additive: clients add this TerminalInfo to
    /// their snapshot.terminals projection. The terminal stays in the snapshot
    /// until a `terminal.exited` event removes it.
    #[serde(rename = "terminal.spawned")]
    TerminalSpawned(TerminalInfo),
    /// Raw PTY output bytes (base64). Additive with terminal.screen — clients
    /// that render via a terminal emulator (xterm.js) use this instead of the
    /// rendered screen spans. Bounded to the <=4096-byte read chunk.
    #[serde(rename = "terminal.data")]
    TerminalData {
        terminal_id: String,
        data_b64: String,
    },
    #[serde(rename = "terminal.exited")]
    TerminalExited { terminal_id: String, code: i32 },

    // ── Orchestration ──
    /// A worker/reviewer node was dispatched.
    #[serde(rename = "orchestration.nodeDispatched")]
    OrchestrationNodeDispatched {
        graph_id: String,
        node_id: String,
        task_id: String,
        agent: String,
        kind: String,
    },
    /// A node completed successfully.
    #[serde(rename = "orchestration.nodeCompleted")]
    OrchestrationNodeCompleted {
        graph_id: String,
        node_id: String,
        task_id: String,
    },
    /// A node failed.
    #[serde(rename = "orchestration.nodeFailed")]
    OrchestrationNodeFailed {
        graph_id: String,
        node_id: String,
        task_id: String,
        reason: String,
    },
    /// All nodes in the orchestration are done.
    #[serde(rename = "orchestration.allComplete")]
    OrchestrationAllComplete { graph_id: String, project: String },

    // ── Daemon → client requests ──
    /// Sent only to the connection chosen to answer it, never broadcast.
    /// Answer with `client.reply` within `timeout_ms`.
    #[serde(rename = "client.request")]
    ClientRequest {
        request_id: String,
        timeout_ms: u64,
        body: crate::ClientRequestBody,
    },
    /// The daemon stopped waiting for a request: it timed out or its caller
    /// went away. A reply sent after this is refused.
    #[serde(rename = "client.requestCancelled")]
    ClientRequestCancelled { request_id: String },

    // ── LSP ──
    /// An opaque LSP JSON-RPC message from a server's stdout.
    #[serde(rename = "lsp.message")]
    LspMessage {
        server_id: String,
        payload: serde_json::Value,
    },
    /// A language server exited (crashed or was stopped).
    #[serde(rename = "lsp.exit")]
    LspExit {
        server_id: String,
        code: Option<i32>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_degraded: Option<String>,
    pub projects: Vec<ProjectInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spaces: Vec<crate::Space>,
    pub services: Vec<ServiceInfo>,
    pub portforwards: Vec<PortForwardInfo>,
    pub tasks: Vec<TaskInfo>,
    pub terminals: Vec<TerminalInfo>,
    /// Always empty: the snapshot deliberately carries no transcripts. A
    /// client that opens a chat fetches that task's whole conversation with
    /// `session.history`, so a transcript still arrives in one piece (see
    /// `docs/adr/0005`).
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub session_history: HashMap<String, Vec<SessionUpdate>>,
    /// All configured agents (enabled or not). Empty until the user completes
    /// the setup wizard.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<AgentConfig>,
    /// Registered agent accounts. Empty until the user adds one; a single
    /// account is still listed so the switcher can show which one is live.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub accounts: Vec<AccountInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub name: String,
    pub path: String,
    /// Inclusive port range assigned to this project.
    pub port_range: (u16, u16),
    /// Where the range came from: an auto scan, a sticky assignment, the
    /// project's declared config range, or a local registry override.
    #[serde(default)]
    pub port_range_source: PortRangeSource,
    /// Name of the project whose declared range this one collides with.
    #[serde(default)]
    pub port_range_conflict: Option<String>,
    /// Services declared in .warpforge.yaml (may not be running).
    pub declared_services: Vec<String>,
    /// Why the personal local config file is being ignored; absent when it
    /// applies or does not exist.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_config_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_error: Option<crate::ConfigError>,
    /// `linked:` entries of the project's workspace.yaml, joined onto its
    /// path with `..` resolved lexically (ADR 0034).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub linked: Vec<String>,
}
