use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::config::{self, Config};
use crate::workflow_config::WorkflowSpec;

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkflowResponse {
    pub task_id: String,
    pub barrier_id: String,
    pub action: WorkflowResponseAction,
    #[serde(default)]
    pub decision: Option<warpforge_protocol::WorkflowDecision>,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub rounds: Option<u32>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowResponseAction {
    Reply,
    Decide,
}

impl WorkflowResponse {
    pub fn validate(&self) -> Result<(), String> {
        if !super::config::atom(&self.task_id) {
            return Err("invalid task_id".into());
        }
        if self.barrier_id.is_empty()
            || self.barrier_id.len() > 256
            || self.barrier_id.chars().any(char::is_control)
        {
            return Err("provide the current barrier_id from get_task".into());
        }
        if self
            .message
            .as_ref()
            .is_some_and(|message| message.chars().count() > 16_000)
            || self
                .note
                .as_ref()
                .is_some_and(|note| note.chars().count() > 16_000)
            || self.rounds.is_some_and(|rounds| !(1..=5).contains(&rounds))
        {
            return Err("workflow response text or rounds exceed the supported limits".into());
        }
        match self.action {
            WorkflowResponseAction::Reply
                if self.message.as_deref().is_none_or(str::is_empty)
                    || self.decision.is_some()
                    || self.rounds.is_some()
                    || self.note.is_some() =>
            {
                Err("reply requires message and does not accept decision".into())
            }
            WorkflowResponseAction::Decide if self.decision.is_none() || self.message.is_some() => {
                Err("decide requires decision and does not accept message".into())
            }
            _ => Ok(()),
        }
    }
}

pub const TAG: &str = "external-mcp";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CreateTask {
    pub operation_key: String,
    pub repository: String,
    pub base: String,
    /// Required unless `backlog_item_id` is set, then forbidden: a linked
    /// task takes both from the native Backlog item.
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub instructions: String,
    pub workflow: String,
    pub implementer: String,
    pub reviewer: String,
    #[serde(default)]
    pub authorize_draft: bool,
    /// Run an existing native Backlog item of the approved project. Left out
    /// of the fingerprint when absent, so operation keys stored before this
    /// field existed still replay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backlog_item_id: Option<String>,
    /// Native lead model for the implementer's agent, forwarded as given.
    /// Left out of the fingerprint when absent, like `backlog_item_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

impl CreateTask {
    pub fn validate(&self, config: &Config) -> Result<(), String> {
        if !config::atom(&self.operation_key)
            || self.repository != config.repository
            || self.base != config.base
        {
            return Err(
                "invalid or unapproved repository, base, workflow, provider or task details".into(),
            );
        }
        if !config.workflows.contains(&self.workflow) {
            return Err(format!(
                "workflow `{}` is not enabled for external MCP; enabled workflows: {}",
                self.workflow,
                config.workflows.join(", ")
            ));
        }
        for (role, agent, supported) in [
            ("implementer", &self.implementer, &config::AGENTS[..]),
            ("reviewer", &self.reviewer, &config::REVIEWERS[..]),
        ] {
            if !supported.contains(&agent.as_str()) {
                return Err(format!(
                    "unsupported {role} `{agent}`; supported agents: {}",
                    supported.join(", ")
                ));
            }
        }
        if let Some(model) = &self.model {
            if model.trim().is_empty() || model.len() > 128 || model.chars().any(char::is_control) {
                return Err("invalid model".into());
            }
        }
        if let Some(item_id) = &self.backlog_item_id {
            if !config::atom(item_id) {
                return Err("invalid backlog_item_id".into());
            }
            if !self.title.trim().is_empty() || !self.instructions.trim().is_empty() {
                return Err(
                    "a task linked to a backlog item takes its title and instructions from the item; omit them"
                        .into(),
                );
            }
        } else if self.title.trim().is_empty()
            || self.title.chars().count() > 140
            || self.title.contains(['\n', '\r', '\0'])
            || self.instructions.trim().is_empty()
            || self.instructions.chars().count() > 16_000
            || self.instructions.contains('\0')
        {
            return Err(
                "invalid or unapproved repository, base, workflow, provider or task details".into(),
            );
        }
        Ok(())
    }

    /// Check that `spec` runs what was asked. A workflow file pins its own
    /// stage agents and they win over the lead agent, so a mismatch would
    /// silently run other agents than the caller named; refuse it instead.
    /// The reviewer is always the workflow's own, never a parameter.
    pub fn check_workflow(&self, spec: &WorkflowSpec) -> Result<(), String> {
        let id = &self.workflow;
        let lead = self.implementer.as_str();
        if spec.verify.is_some() {
            return Err(format!(
                "workflow `{id}` has a verify stage, which needs the project checkout and the desktop app; external tasks run in an isolated worktree"
            ));
        }
        let implement = spec.implement.agent.as_deref().unwrap_or(lead);
        let fix = spec
            .fix
            .agent
            .as_deref()
            .or(spec.implement.agent.as_deref())
            .unwrap_or(lead);
        for (stage, agent) in [("implements", implement), ("repairs", fix)] {
            if agent != self.implementer {
                return Err(format!(
                    "workflow `{id}` {stage} with {agent}, not {}; choose a workflow whose implementer is {}",
                    self.implementer, self.implementer
                ));
            }
        }
        for reviewer in &spec.review.reviewers {
            let agent = reviewer.agent.as_deref().unwrap_or(lead);
            if agent != self.reviewer {
                return Err(format!(
                    "workflow `{id}` reviews with {agent}, not {}; choose a workflow whose reviewer is {}",
                    self.reviewer, self.reviewer
                ));
            }
        }
        if let Some(agent) = crate::daemon::runner::pipeline_agents(spec, lead)
            .into_iter()
            .find(|agent| !config::AGENTS.contains(&agent.as_str()))
        {
            return Err(format!(
                "workflow `{id}` also runs agent {agent}, which external tasks cannot use; supported agents: {}",
                config::AGENTS.join(", ")
            ));
        }
        if self.model.is_some() && (spec.implement.model.is_some() || spec.fix.model.is_some()) {
            return Err(format!(
                "workflow `{id}` pins its own model for the implement or fix stage; omit model"
            ));
        }
        Ok(())
    }

    pub fn fingerprint(&self) -> anyhow::Result<String> {
        Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(self)?)))
    }
}

#[cfg(test)]
mod response_tests {
    use super::*;

    #[test]
    fn workflow_response_requires_a_current_barrier_and_matching_action_fields() {
        let reply = WorkflowResponse {
            task_id: "t_fixture".into(),
            barrier_id: "t_fixture:1".into(),
            action: WorkflowResponseAction::Reply,
            decision: None,
            message: Some("owner answer".into()),
            rounds: None,
            note: None,
        };
        assert!(reply.validate().is_ok());

        let mut missing_barrier = reply.clone();
        missing_barrier.barrier_id.clear();
        assert!(missing_barrier.validate().is_err());

        let mut mismatched = reply;
        mismatched.decision = Some(warpforge_protocol::WorkflowDecision::Stop);
        assert!(mismatched.validate().is_err());

        let mut oversized = WorkflowResponse {
            task_id: "t_fixture".into(),
            barrier_id: "t_fixture:1".into(),
            action: WorkflowResponseAction::Reply,
            decision: None,
            message: Some("x".repeat(16_001)),
            rounds: None,
            note: None,
        };
        assert!(oversized.validate().is_err());
        oversized.action = WorkflowResponseAction::Decide;
        oversized.decision = Some(warpforge_protocol::WorkflowDecision::Extend);
        oversized.rounds = Some(6);
        assert!(oversized.validate().is_err());
    }
}

/// Idempotency mapping for a native Factory task submitted through MCP.
/// Persisted atomically with the native task and queue entry.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Operation {
    pub key: String,
    pub fingerprint: String,
    pub task_id: String,
    pub repository: String,
    pub project: String,
    pub project_path: PathBuf,
    pub base: String,
    #[serde(default)]
    pub authorize_draft: bool,
}
