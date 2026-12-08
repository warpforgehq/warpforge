use std::collections::HashMap;

use warpforge_protocol as wire;

use crate::daemon::acp::{AcpUpdate, TurnInitiator};
use crate::daemon::actor::transcript::StageText;
use crate::daemon::actor::{Daemon, Event};
use crate::daemon::task::TaskStatus;
use crate::daemon::wire as wireconv;

impl Daemon {
    /// An update from a session run other than the task's live one: a
    /// replacement session started after the old one was dropped.
    fn is_stale_run(&self, task_id: &str, run_id: u64) -> bool {
        self.sessions
            .get(task_id)
            .is_some_and(|handle| handle.run_id() != run_id)
    }

    pub(crate) async fn handle_acp_update(&mut self, task_id: String, update: AcpUpdate) {
        match update {
            AcpUpdate::SessionStarted { session_id } => {
                // A hard stop removes the handle before awaiting process exit.
                // Ignore an initialize reply that was already queued behind
                // that stop; otherwise it would resurrect the cancelled child
                // task as Running after task.cancel was acknowledged.
                if !self.sessions.contains_key(&task_id) {
                    return;
                }
                let agent_id = self.session_health_agent(&task_id);
                if let Some(task) = self.tasks.get_mut(&task_id) {
                    task.attach_session(session_id);
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
                // A completed handshake proves the install works, whatever
                // earlier probe or session start had marked it broken.
                if let Some(id) = agent_id {
                    self.clear_agent_health(&id);
                }
            }
            AcpUpdate::AgentText(text) => {
                self.emit_acp_session(&task_id, wire::SessionUpdate::AgentText { text })
            }
            AcpUpdate::AgentThought(text) => {
                self.emit_acp_session(&task_id, wire::SessionUpdate::AgentThought { text })
            }
            AcpUpdate::ToolCall {
                id,
                title,
                status,
                kind,
                content,
            } => {
                self.keepers_tool_call(&task_id, &id, &kind, &title, &status);
                self.emit_acp_session(
                    &task_id,
                    wire::SessionUpdate::ToolCall {
                        tool_call_id: id,
                        title,
                        status: wireconv::tool_status(&status),
                        started_at: None,
                        tool_kind: kind,
                        content,
                    },
                )
            }
            AcpUpdate::Plan { entries } => {
                self.emit_acp_session(&task_id, wire::SessionUpdate::Plan { entries })
            }
            AcpUpdate::AvailableCommands { commands } => self.emit_acp_session(
                &task_id,
                wire::SessionUpdate::AvailableCommands { commands },
            ),
            AcpUpdate::ConfigOptions { options } => {
                if let Some(task) = self.tasks.get_mut(&task_id) {
                    // A stale mismatch that the live session has since
                    // resolved (e.g. the agent applied the model late) must
                    // not linger.
                    let model_now_matches = task.model.as_ref().is_some_and(|intent| {
                        options
                            .iter()
                            .find(|o| crate::daemon::acp::is_model_selector(o))
                            .is_some_and(|o| &o.current_value == intent)
                    });
                    if model_now_matches {
                        task.blocked_reason = None;
                        task.blocked_kind = None;
                    }
                    task.config_options = options;
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
            }
            AcpUpdate::Usage { used, size, cost } => {
                self.advisor_usage(&task_id, cost.as_ref());
                self.keepers_usage(&task_id, cost.as_ref());
                self.smith_note_cost(&task_id, cost.as_ref());
                self.emit_session_unless_last_duplicate(
                    &task_id,
                    wire::SessionUpdate::Usage { used, size, cost },
                )
            }
            AcpUpdate::PromptCapabilities {
                image,
                embedded_context,
            } => self.emit_session(
                &task_id,
                wire::SessionUpdate::PromptCapabilities {
                    image,
                    embedded_context,
                },
            ),
            AcpUpdate::FileEdit {
                path,
                tool_call_id,
                additions,
                deletions,
                hunks,
            } => {
                self.keepers_wrote(&task_id, &path);
                let update = wire::SessionUpdate::FileEdit {
                    path,
                    tool_call_id: Some(tool_call_id),
                    additions,
                    deletions,
                    hunks,
                };
                if self.should_skip_resume_replay(&task_id, &update) {
                    return;
                }
                if let Some(task) = self.tasks.get_mut(&task_id) {
                    task.files_changed += 1;
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
                self.emit_session(&task_id, update);
            }
            AcpUpdate::PermissionRequest {
                request_id,
                title,
                options,
                tool_call_id,
                warpforge_tool,
                facts,
            } => {
                let request = wire::SessionUpdate::PermissionRequest {
                    request_id: request_id.clone(),
                    title,
                    options: options.clone(),
                    tool_call_id,
                    browser_origin: None,
                };
                if self.advisor_answers_permission(&task_id, request.clone(), warpforge_tool) {
                    return;
                }
                self.pending_permissions
                    .record(&task_id, &request_id, &options);
                let turn = self.turns.get(&task_id).map_or(0, |turn| turn.seq);
                self.pending_permissions.describe(&request_id, *facts, turn);
                self.emit_acp_session(&task_id, request)
            }
            // A prompt left the queue: the agent is working on it now, whether
            // it was typed a second ago or has been waiting for a turn. The
            // turn buffer starts here, so a cut-short turn's fragment cannot
            // end up in what this one delivers, and the echo below opens the
            // turn it belongs to.
            AcpUpdate::TurnStarted {
                run_id,
                echo,
                initiator,
                peer,
                smith,
            } => {
                // With no session left the task was cancelled, failed or
                // replaced: it must not turn Running, and `drop_session`
                // already held what the prompt carried.
                if self.is_stale_run(&task_id, run_id) || !self.sessions.contains_key(&task_id) {
                    return;
                }
                self.turn_updates.remove(&task_id);
                let turn = self.turns.entry(task_id.clone()).or_default();
                turn.seq += 1;
                turn.active = true;
                self.mark_task_running(&task_id);
                self.advisor_turn_started(&task_id);
                self.keepers_turn_started(&task_id);
                self.peers_turn_started(&task_id, initiator, peer);
                self.conversation_turn_started(&task_id);
                self.smith_turn_started(&task_id, smith);
                self.smith_report_turn_started(&task_id);
                self.smith_note_turn(&task_id);
                if let Some(echo) = echo {
                    let update = match initiator {
                        TurnInitiator::Keeper => {
                            wire::SessionUpdate::KeeperRequest { text: echo.text }
                        }
                        _ => wire::SessionUpdate::UserMessage {
                            text: echo.text,
                            attachments: echo.attachments,
                        },
                    };
                    // A reconnect retry can submit the same text again after
                    // the first attempt was already recorded; drop only that
                    // exact consecutive duplicate.
                    self.emit_session_unless_last_duplicate(&task_id, update);
                }
            }
            AcpUpdate::QueueChanged { run_id, queued } => {
                if self.is_stale_run(&task_id, run_id) {
                    return;
                }
                self.peers_queue_changed(&task_id, &queued);
                if let Some(task) = self.tasks.get_mut(&task_id) {
                    if task.queued_prompts != queued {
                        task.queued_prompts = queued;
                        let updated = task.clone();
                        self.emit(Event::TaskUpdated(updated));
                    }
                }
            }
            AcpUpdate::TurnEnded {
                run_id,
                stop_reason,
                initiator,
                interrupted,
            } => {
                if self.is_stale_run(&task_id, run_id) {
                    return;
                }
                if let Some(turn) = self.turns.get_mut(&task_id) {
                    turn.active = false;
                }
                // The CLI that just stopped working may have refreshed its
                // token; if it did so in the shared home, the vault that owns
                // that login is now stale. Ask before any of the early returns
                // below — a replayed or workflow turn rotates tokens too.
                self.capture_credentials();
                // A clean turn end completes the node; a "disconnected" stop is
                // the agent process dying, which we treat as a failure.
                let success = stop_reason != "disconnected";
                let workflow_child = self.workflow_child_of(&task_id).is_some();
                // A cut-short turn left a fragment, not a stage result: the
                // task is still the pipeline's, but the pipeline must not move.
                let stage_finished = workflow_child && !interrupted;
                let update = wire::SessionUpdate::TurnEnded { stop_reason };
                if self.should_skip_resume_replay(&task_id, &update) {
                    return;
                }
                self.emit_session(&task_id, update);
                self.peers_turn_ended(&task_id);
                // Turn over: the ball is in the human's court either way, so the
                // status is just `Waiting`. This used to branch on
                // `files_changed` to pick `NeedsReview` vs `Idle` — one
                // lifecycle state spelled two ways, keyed off a field the task
                // already carries. Consumers that care whether there is a diff
                // read `files_changed` directly.
                //
                // Workflow children have different semantics: their output is
                // consumed by the pipeline, so the workflow handler below owns
                // their terminal/waiting status.
                if !workflow_child {
                    if let Some(task) = self.tasks.get_mut(&task_id) {
                        if task.status == TaskStatus::Running {
                            task.set_status(TaskStatus::Waiting);
                            let updated = task.clone();
                            self.persist(&updated);
                            self.emit(Event::TaskUpdated(updated));
                        }
                    }
                }
                if !interrupted {
                    self.advisor_turn_ended(&task_id, success);
                }
                self.keepers_turn_ended(&task_id, success, interrupted);
                if stage_finished {
                    // A workflow stage finished — advance the pipeline. Parse
                    // only the latest turn's text from the in-memory turn buffer
                    // (bounded by a turn): answered questions and superseded
                    // verdicts from earlier turns must not count. The legacy
                    // orchestrator inbox path does not apply here.
                    let text = self.collect_stage_text(&task_id);
                    self.workflow_stage_finished(&task_id, success, text).await;
                }
                // A scheduled run is closed by its turn ending, so a turn cut
                // short has to close it too — otherwise the run stays Running
                // forever. A person's own turn in that task is not the run's.
                if interrupted && initiator.feeds_automation() {
                    self.automation_task_interrupted(&task_id);
                }
                // If we are an orchestrator whose sub-agents finished mid-turn,
                // process them now that the turn is over. An interrupted turn
                // keeps the flag: the nudge belongs after the next real end,
                // not in front of the message the user just forced through.
                if !interrupted && self.pending_wake.remove(&task_id) {
                    self.wake_parent(&task_id);
                }
                // The finished turn's text is delivered back as
                // Command::TaskOutputReady, which notifies the orchestrator and
                // the parent inbox. Only ask for it when somebody consumes it:
                // both consumers are no-ops for an ordinary task.
                if !interrupted && self.turn_output_has_consumer(&task_id, workflow_child) {
                    self.request_task_output(&task_id, success, workflow_child, initiator);
                }
                // Last: the reply reads this turn's buffer, and the next
                // channel turn needs the status already back to Waiting.
                self.conversation_turn_ended(&task_id, interrupted).await;
            }
            AcpUpdate::ModelMismatch { message } => {
                // Non-fatal: the session keeps running, so no handle removal
                // and no status change — but the user must be able to see
                // later that the task is not on the model they asked for.
                if let Some(task) = self.tasks.get_mut(&task_id) {
                    task.blocked_reason = Some(message);
                    task.blocked_kind = Some(wire::TaskBlockedKind::ModelMismatch);
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
            }
            AcpUpdate::Error {
                run_id,
                message,
                kind,
            } => {
                if self
                    .sessions
                    .get(&task_id)
                    .is_some_and(|handle| handle.run_id() != run_id)
                {
                    return;
                }
                let reason = message.clone();
                // Classified the same way a probe or install verification is:
                // only a broken-install signature marks the agent, so an
                // unrelated failure (auth, network) leaves health untouched.
                if let Some(id) = self.session_health_agent(&task_id) {
                    self.note_agent_failure(&id, &message);
                }
                // Remove dead ACP handle so subsequent prompts trigger resume.
                self.drop_session(&task_id);
                self.drop_pending_permissions(&task_id);
                if let Some(task) = self.tasks.get_mut(&task_id) {
                    task.blocked_reason = Some(message);
                    task.blocked_kind = kind;
                    // A lost session id refers to nothing, so keeping it would
                    // retry session/load and fail identically on every later
                    // prompt. Dropping it lets the next one start fresh; the
                    // conversation Warpforge stored is untouched either way.
                    if matches!(kind, Some(wire::TaskBlockedKind::SessionLost)) {
                        task.session_id = None;
                    }
                    task.set_status(TaskStatus::Blocked);
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
                self.notify_orch_finished(&task_id, false, reason.clone());
                self.advisor_session_failed(&task_id, &reason);
                self.keepers_session_failed(&task_id, &reason);
                if self.workflow_child_of(&task_id).is_some() {
                    self.workflow_stage_finished(
                        &task_id,
                        false,
                        StageText {
                            closing: reason.clone(),
                            full: reason,
                        },
                    )
                    .await;
                } else {
                    self.deliver_child_result(&task_id, false, reason);
                }
            }
        }
    }
    fn emit_acp_session(&mut self, task_id: &str, mut update: wire::SessionUpdate) {
        if self.should_skip_resume_replay(task_id, &update) {
            return;
        }
        if let wire::SessionUpdate::ToolCall {
            tool_call_id,
            started_at,
            status,
            ..
        } = &mut update
        {
            *started_at = Some(tool_call_started_at(
                &mut self.tool_call_starts,
                (task_id.to_string(), tool_call_id.clone()),
                *status,
            ));
        }
        self.emit_session(task_id, update);
    }
}

fn tool_call_started_at(
    starts: &mut HashMap<(String, String), u64>,
    key: (String, String),
    status: wire::ToolCallStatus,
) -> u64 {
    let now = || {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    };
    match status {
        wire::ToolCallStatus::Pending | wire::ToolCallStatus::InProgress => {
            *starts.entry(key).or_insert_with(now)
        }
        wire::ToolCallStatus::Completed | wire::ToolCallStatus::Failed => {
            starts.remove(&key).unwrap_or_else(now)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wire::ToolCallStatus::*;

    #[test]
    fn completed_and_failed_calls_release_their_start_times() {
        let mut starts = HashMap::new();
        let first = ("task".into(), "first".into());
        let second = ("task".into(), "second".into());
        starts.insert(first.clone(), 10);
        starts.insert(second.clone(), 20);

        assert_eq!(
            tool_call_started_at(&mut starts, first.clone(), InProgress),
            10
        );
        assert_eq!(
            tool_call_started_at(&mut starts, first.clone(), Completed),
            10
        );
        assert_eq!(starts, HashMap::from([(second.clone(), 20)]));
        assert_eq!(tool_call_started_at(&mut starts, second, Failed), 20);
        tool_call_started_at(&mut starts, first, Completed);
        assert!(starts.is_empty());
    }
}
