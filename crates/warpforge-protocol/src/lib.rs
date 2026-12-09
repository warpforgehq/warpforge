//! Wire types for the warpforge daemon API.
//!
//! Transport: WebSocket on 127.0.0.1 (endpoint + auth token published in
//! `~/.warpforge/daemon.json`). Every frame is a JSON object in one of three
//! shapes:
//!
//! - client → daemon  request:  `{ "id": 7, "method": "task.create", "params": { … } }`
//! - daemon → client  response: `{ "id": 7, "result": { … } }` or `{ "id": 7, "error": { … } }`
//! - daemon → client  event:    `{ "event": "service.log", "data": { … } }`
//!
//! Events are broadcast to every subscribed client — the daemon has no concept
//! of a "primary" UI. Clients call `state.subscribe` once after connecting and
//! receive a full [`Snapshot`] followed by incremental events.
//!
//! This crate is deliberately dependency-light (serde only) so the TUI, the
//! Tauri shell's Rust side, and any future client can share it without pulling
//! in daemon internals.

use serde::{Deserialize, Serialize};

pub mod advisor;
pub use advisor::*;

pub mod agents;
pub use agents::*;

pub mod automations;
pub use automations::*;

pub mod backlog;
pub use backlog::*;

pub mod browser;
pub use browser::*;

pub mod channels;
pub use channels::*;

pub mod event;
pub use event::*;

pub mod explorer;
pub use explorer::*;

pub mod git;
pub use git::*;

pub mod html_render;

pub mod keep_awake;
pub use keep_awake::*;

pub mod keepers;
pub use keepers::*;

pub mod method;
pub use method::*;

pub mod peers;
pub use peers::*;

mod project_config;
pub use project_config::*;

pub mod project;
pub use project::*;

pub mod prompts;
pub use prompts::*;

pub mod pulls;
pub use pulls::*;

pub mod runner;
pub use runner::*;

pub mod runner_wait;
pub use runner_wait::*;

pub mod runtime;
pub use runtime::*;

pub mod smiths;
pub use smiths::*;

pub mod spaces;
pub use spaces::*;

pub mod tasks;
pub use tasks::*;

pub mod tracker;
pub use tracker::*;

pub mod workflow;
pub use workflow::*;

pub mod workflow_verify;
pub use workflow_verify::*;

pub mod worktrees;
pub use worktrees::*;

#[cfg(test)]
mod agent_health_tests;
#[cfg(test)]
mod tests;

/// Version of the daemon WebSocket contract. Bump this only for a breaking
/// wire change; application versions may advance without changing it.
pub const PROTOCOL_VERSION: u32 = 1;

pub(crate) fn default_true() -> bool {
    true
}

/// A client → daemon frame.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Request {
    pub id: u64,
    #[serde(flatten)]
    pub method: Method,
}

/// A daemon → client frame.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
// Events intentionally stay inline: this is the shared wire envelope and
// boxing only one variant would leak an allocation detail into every client.
#[allow(clippy::large_enum_variant)]
pub enum ServerMessage {
    Response { id: u64, result: serde_json::Value },
    Error { id: u64, error: RpcError },
    Event(Event),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RpcError {
    #[serde(flatten)]
    pub code: ErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidRequest,
    NotFound,
    Conflict,
    ConfigChanged {
        fingerprint: Option<String>,
    },
    ConfigInvalid {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        line: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        column: Option<usize>,
    },
    /// The permission request was already answered by someone else; answers are
    /// first-writer-wins, so this one changed nothing.
    PermissionAlreadyResolved,
    AgentUnavailable,
    /// The agent is installed but cannot start — typically a global install
    /// missing its platform optional dependencies. A client can offer a
    /// reinstall rather than retrying the same broken binary.
    AgentBrokenInstall,
    Internal,
    Updating,
}
