//! Arguments of the owner-control tools. Validation only: which session is
//! live, which request is pending and which turn is current are decided by the
//! daemon when the call arrives.

use serde::Deserialize;

use super::config::atom;

const MAX_MESSAGE: usize = 16_000;

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResumeTask {
    pub task_id: String,
    #[serde(default)]
    pub note: Option<String>,
}

impl ResumeTask {
    pub fn validate(&self) -> Result<(), String> {
        if !atom(&self.task_id) {
            return Err("provide a valid task_id".into());
        }
        if self
            .note
            .as_ref()
            .is_some_and(|note| note.chars().count() > MAX_MESSAGE || note.contains('\0'))
        {
            return Err("note must be at most 16000 characters".into());
        }
        Ok(())
    }
}

/// An id the daemon issued and the caller echoes back.
fn issued(id: &str) -> bool {
    !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum PermissionDecision {
    /// The native one-time allow. There is no "always".
    Allow,
    Deny,
}

impl PermissionDecision {
    pub fn outcome(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Deny => "deny",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PermissionResponse {
    pub task_id: String,
    pub session_id: String,
    pub request_id: String,
    pub decision: PermissionDecision,
}

impl PermissionResponse {
    pub fn validate(&self) -> Result<(), String> {
        if !atom(&self.task_id) || !atom(&self.session_id) || !issued(&self.request_id) {
            return Err("provide task_id, session_id and request_id from get_task".into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum SendMode {
    /// Wait behind the running turn.
    Queue,
    /// The native "send all now": end the running turn and send what waits.
    SendNow,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionMessage {
    pub task_id: String,
    pub session_id: String,
    pub turn_id: String,
    pub mode: SendMode,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub owner_authorized_interrupt: bool,
}

impl SessionMessage {
    pub fn validate(&self) -> Result<(), String> {
        if !atom(&self.task_id) || !atom(&self.session_id) || !issued(&self.turn_id) {
            return Err("provide task_id, session_id and turn_id from get_task".into());
        }
        if self.message.as_ref().is_some_and(|message| {
            message.trim().is_empty()
                || message.chars().count() > MAX_MESSAGE
                || message.contains('\0')
        }) {
            return Err("message must be 1 to 16000 characters".into());
        }
        match self.mode {
            SendMode::Queue if self.message.is_none() => Err("queue requires a message".into()),
            SendMode::Queue if self.owner_authorized_interrupt => {
                Err("queue never interrupts; omit owner_authorized_interrupt".into())
            }
            SendMode::SendNow if !self.owner_authorized_interrupt => Err(
                "send_now cuts the running turn short and requires owner_authorized_interrupt=true"
                    .into(),
            ),
            _ => Ok(()),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskOutput {
    pub task_id: String,
    /// A path from `changes.files`, to read its bounded diff.
    #[serde(default)]
    pub diff_path: Option<String>,
}

impl TaskOutput {
    pub fn validate(&self) -> Result<(), String> {
        if !atom(&self.task_id) {
            return Err("invalid task_id".into());
        }
        if self
            .diff_path
            .as_ref()
            .is_some_and(|path| path.is_empty() || path.len() > 1024 || path.contains('\0'))
        {
            return Err("invalid diff_path".into());
        }
        Ok(())
    }
}
