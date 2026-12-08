//! What an external task's stage sessions are doing right now, read from the
//! daemon's own session, permission and queue state. `running` on a task says
//! only that its pipeline has not stopped; this says whether a turn is in
//! progress, waiting on a permission, or neither.

use std::collections::BTreeMap;

use serde_json::{json, Value};
use warpforge_protocol as wire;

use crate::daemon::acp::PermissionFacts;
use crate::daemon::actor::Daemon;
use crate::daemon::runtime::store_read;
use crate::daemon::workflow::{RunState, StageKind};
use crate::external_mcp::redact::{show, Keep, Shown};

const PERMISSION_DETAIL: usize = 4_000;
const SUMMARY: usize = 200;
const QUEUED_SHOWN: usize = 10;

/// One pending prompt as an owner outside the app may see and answer it.
pub(super) struct PermissionView {
    pub(super) request_id: String,
    pub(super) tool: Shown,
    pub(super) kind: String,
    pub(super) details: Shown,
    pub(super) choices: Vec<&'static str>,
    /// Why `allow` (or any choice at all) is missing.
    pub(super) limitation: Option<&'static str>,
}

impl PermissionView {
    fn json(&self) -> Value {
        json!({
            "request_id": self.request_id,
            "tool": self.tool.text,
            "kind": self.kind,
            "details": self.details.text,
            "details_complete": self.details.complete(),
            "choices": self.choices,
            "limitation": self.limitation,
        })
    }
}

/// Why a one-time allow cannot be delegated for this request, if it cannot.
/// Only a single, fully visible action is: an agent's own tool prompt from
/// Claude, or one MCP tool call from either agent.
fn allow_limitation(
    agent: &str,
    offered: &[String],
    facts: &PermissionFacts,
    has_arguments: bool,
    complete: bool,
) -> Option<&'static str> {
    let widens = facts.kind == "fetch"
        || facts
            .input
            .as_ref()
            .and_then(Value::as_object)
            .is_some_and(|input| {
                [
                    "additionalPermissions",
                    "url",
                    "dangerouslyDisableSandbox",
                    "sandbox_permissions",
                ]
                .iter()
                .any(|key| {
                    input
                        .get(*key)
                        .is_some_and(|value| !matches!(value, Value::Null | Value::Bool(false)))
                })
            });
    if !offered.iter().any(|option| option == "allow") {
        Some("the agent offered no one-time allow")
    } else if facts.allow_once_options != 1 {
        Some("this grants a set of permissions rather than one action")
    } else if widens {
        Some("this would widen sandbox or network access")
    } else if facts.kind == "switch_mode" {
        Some("this would change the session's permission mode")
    } else if !facts.mcp_tool_approval && agent != "claude" {
        Some("Codex command, file and permission approvals can act outside its sandbox")
    } else if !has_arguments {
        Some("the request's arguments are not available to review")
    } else if !complete {
        Some("part of the request is hidden or cut off, so it cannot be reviewed in full")
    } else {
        None
    }
}

impl Daemon {
    /// The stage sessions the pipeline is running. Empty at a barrier: there
    /// the native workflow reply or decision is the way in.
    pub(super) fn external_stage_sessions(&self, task_id: &str) -> BTreeMap<String, StageKind> {
        let Some(run) = self.workflow_runs.get(task_id) else {
            return BTreeMap::new();
        };
        if !matches!(run.state, RunState::Running { .. }) {
            return BTreeMap::new();
        }
        run.review_pending
            .keys()
            .map(|child| (child.clone(), StageKind::Review))
            .chain(
                run.active_children
                    .iter()
                    .map(|(child, stage)| (child.clone(), *stage)),
            )
            .collect()
    }

    /// The native identity of the turn `session_id` is on, and whether it is
    /// still running. `None` without a live session.
    pub(super) fn external_turn(&self, session_id: &str) -> Option<(String, bool)> {
        let handle = self
            .sessions
            .get(session_id)
            .filter(|handle| handle.is_alive())?;
        let turn = self.turns.get(session_id).copied().unwrap_or_default();
        Some((
            format!("{session_id}:{}:{}", handle.run_id(), turn.seq),
            turn.active,
        ))
    }

    /// Prompts waiting on this session. One raised by a turn that has since
    /// ended is gone: nothing would receive its answer.
    pub(super) fn external_permissions(
        &self,
        session_id: &str,
        worktree: Option<&str>,
    ) -> Vec<PermissionView> {
        let Some(requests) = self.pending_permissions.by_task.get(session_id) else {
            return Vec::new();
        };
        let turn = self.turns.get(session_id).copied().unwrap_or_default();
        let agent = self
            .tasks
            .get(session_id)
            .map(|task| task.agent.as_str())
            .unwrap_or_default();
        let updates = self
            .turn_updates
            .get(session_id)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut views = Vec::new();
        for (request_id, offered) in requests {
            let Some((facts, raised_in)) = self.pending_permissions.facts(request_id) else {
                // The app's own prompt (such as a browser site grant).
                if self
                    .pending_permissions
                    .daemon_asks
                    .contains_key(request_id)
                {
                    views.push(PermissionView {
                        request_id: request_id.clone(),
                        tool: show("Warpforge prompt", None, SUMMARY, Keep::Start),
                        kind: String::new(),
                        details: show("", None, 0, Keep::Start),
                        choices: Vec::new(),
                        limitation: Some("answer this prompt in the Warpforge app"),
                    });
                }
                continue;
            };
            if !turn.active || *raised_in != turn.seq {
                continue;
            }
            let call_id = updates.iter().rev().find_map(|update| match update {
                wire::SessionUpdate::PermissionRequest {
                    request_id: id,
                    tool_call_id,
                    ..
                } if id == request_id => tool_call_id.as_deref(),
                _ => None,
            });
            let mut call_title = None;
            let mut call_content = None;
            for update in updates {
                if let wire::SessionUpdate::ToolCall {
                    tool_call_id,
                    title,
                    content,
                    ..
                } = update
                {
                    if Some(tool_call_id.as_str()) == call_id {
                        call_title = Some(title.as_str());
                        call_content = content.as_deref().or(call_content);
                    }
                }
            }
            let input = facts
                .input
                .as_ref()
                .and_then(|input| serde_json::to_string_pretty(input).ok());
            let has_arguments = input.is_some() || call_content.is_some();
            let tool = call_title.unwrap_or(&facts.title);
            let mut parts = vec![tool.to_string()];
            if facts.title != tool {
                parts.push(facts.title.clone());
            }
            parts.extend(input);
            parts.extend(call_content.map(str::to_string));
            parts.extend(facts.text.clone());
            if !facts.locations.is_empty() {
                parts.push(format!("paths: {}", facts.locations.join(", ")));
            }
            parts.retain(|part| !part.is_empty());
            let details = show(&parts.join("\n"), worktree, PERMISSION_DETAIL, Keep::Start);
            let limitation =
                allow_limitation(agent, offered, facts, has_arguments, details.complete());
            let mut choices = Vec::new();
            if limitation.is_none() {
                choices.push("allow");
            }
            if offered.iter().any(|option| option == "deny") {
                choices.push("deny");
            }
            views.push(PermissionView {
                request_id: request_id.clone(),
                tool: show(tool, worktree, SUMMARY, Keep::Start),
                kind: facts.kind.clone(),
                details,
                choices,
                limitation,
            });
        }
        views.sort_by(|a, b| a.request_id.cmp(&b.request_id));
        views
    }

    /// One word for what the task is actually doing.
    pub(super) fn external_activity(&self, task_id: &str) -> &'static str {
        match self.runner.entries.get(task_id).map(|entry| entry.state) {
            Some(wire::RunnerEntryState::Queued) => return "queued",
            Some(wire::RunnerEntryState::Delivering) => return "delivering",
            _ => {}
        }
        let Some(run) = self.workflow_runs.get(task_id) else {
            return "unknown";
        };
        match run.state {
            RunState::AwaitingReply { .. }
            | RunState::AwaitingLimitDecision { .. }
            | RunState::AwaitingVerifyDecision { .. } => return "waiting_workflow_response",
            RunState::Paused { .. } => return "paused",
            RunState::Done | RunState::Failed => return "finished",
            RunState::Running { .. } => {}
        }
        let sessions = self.external_stage_sessions(task_id);
        if sessions
            .keys()
            .any(|id| !self.external_permissions(id, None).is_empty())
        {
            return "waiting_permission";
        }
        let turns: Vec<_> = sessions
            .keys()
            .filter_map(|id| self.external_turn(id))
            .collect();
        if turns.iter().any(|(_, active)| *active) {
            "turn_running"
        } else if turns.is_empty() {
            "no_live_session"
        } else {
            "turn_idle"
        }
    }

    /// The current stage sessions with their turn, queue, pending prompts and
    /// last stored activity.
    pub(super) async fn external_sessions(&mut self, task_id: &str) -> Vec<Value> {
        let worktree = self
            .tasks
            .get(task_id)
            .and_then(|task| task.worktree.clone());
        let stages = self.external_stage_sessions(task_id);
        self.persist.flush().await;
        let ids: Vec<String> = stages.keys().cloned().collect();
        let recent = store_read(self.store.clone(), move |store| {
            ids.iter()
                .map(|id| {
                    store
                        .load_recent_session_updates(id, 50)
                        .map(|updates| (id.clone(), updates))
                })
                .collect::<anyhow::Result<BTreeMap<_, _>>>()
        })
        .await
        .and_then(Result::ok)
        .unwrap_or_default();
        stages
            .iter()
            .map(|(id, stage)| {
                let task = self.tasks.get(id);
                let turn = self.external_turn(id);
                let permissions = self.external_permissions(id, worktree.as_deref());
                let state = match &turn {
                    None => "no_live_session",
                    Some(_) if !permissions.is_empty() => "waiting_permission",
                    Some((_, true)) => "turn_running",
                    Some((_, false)) => "turn_idle",
                };
                let queued: Vec<Value> = task
                    .map(|task| task.queued_prompts.as_slice())
                    .unwrap_or_default()
                    .iter()
                    .take(QUEUED_SHOWN)
                    .map(|queued| {
                        json!({
                            "from": queued.initiator,
                            "preview": show(&queued.text, worktree.as_deref(), SUMMARY, Keep::Start).text,
                        })
                    })
                    .collect();
                let last = recent
                    .get(id)
                    .and_then(|updates| {
                        updates.iter().rev().find_map(|(at, update)| {
                            activity(update).map(|(kind, summary)| {
                                json!({
                                    "at": at,
                                    "kind": kind,
                                    "summary": show(&summary, worktree.as_deref(), SUMMARY, Keep::End).text,
                                })
                            })
                        })
                    });
                json!({
                    "session_id": id,
                    "stage": stage.label(),
                    "agent": task.map(|task| task.agent.as_str()),
                    "state": state,
                    "turn_id": turn.map(|(turn_id, _)| turn_id),
                    "queued_messages": queued,
                    "pending_permissions": permissions.iter().map(PermissionView::json).collect::<Vec<_>>(),
                    "last_activity": last,
                })
            })
            .collect()
    }
}

/// What a stored update says the session did. Usage counts and the like are
/// not activity.
fn activity(update: &wire::SessionUpdate) -> Option<(&'static str, String)> {
    Some(match update {
        wire::SessionUpdate::AgentText { text } => ("agent_text", text.clone()),
        wire::SessionUpdate::ToolCall { title, .. } => ("tool_call", title.clone()),
        wire::SessionUpdate::FileEdit { path, .. } => ("file_edit", path.clone()),
        wire::SessionUpdate::PermissionRequest { title, .. } => {
            ("permission_request", title.clone())
        }
        wire::SessionUpdate::PermissionResolved { outcome, .. } => {
            ("permission_resolved", outcome.clone())
        }
        wire::SessionUpdate::UserMessage { text, .. } => ("owner_message", text.clone()),
        wire::SessionUpdate::TurnEnded { stop_reason } => ("turn_ended", stop_reason.clone()),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_one_time_allow_is_delegated_only_for_a_single_fully_visible_action() {
        let offered: Vec<String> = ["allow", "allow_always", "deny"].map(String::from).into();
        let facts = |kind: &str, mcp: bool, input: Value| PermissionFacts {
            kind: kind.into(),
            input: (!input.is_null()).then_some(input),
            mcp_tool_approval: mcp,
            allow_once_options: 1,
            ..Default::default()
        };
        let check = |agent: &str, facts: &PermissionFacts, args: bool, complete: bool| {
            allow_limitation(agent, &offered, facts, args, complete)
        };
        let bash = facts("execute", false, json!({"command": "ls"}));
        assert_eq!(check("claude", &bash, true, true), None);
        assert!(check("codex", &bash, true, true).is_some());
        assert_eq!(
            check("codex", &facts("execute", true, Value::Null), true, true),
            None
        );
        assert!(check("claude", &bash, false, true).is_some());
        assert!(check("claude", &bash, true, false).is_some());
        for widening in [
            facts(
                "execute",
                false,
                json!({"command": "x", "dangerouslyDisableSandbox": true}),
            ),
            facts(
                "execute",
                false,
                json!({"additionalPermissions": {"network": true}}),
            ),
            facts("fetch", false, json!({"query": "x"})),
            facts("switch_mode", false, json!({"plan": "x"})),
        ] {
            assert!(
                check("claude", &widening, true, true).is_some(),
                "{widening:?}"
            );
        }
        let mut grant = facts("other", true, json!({}));
        grant.allow_once_options = 2;
        assert!(check("codex", &grant, true, true).is_some());
        assert!(allow_limitation("claude", &["deny".into()], &bash, true, true).is_some());
    }
}
