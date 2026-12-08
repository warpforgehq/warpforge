//! Owner actions on an external task's live stage session. Both delegate to
//! the paths the desktop app uses: the permission answer, `session.prompt` and
//! `session.interrupt`. The caller names the task, and the session, request or
//! turn it read from `get_task`; anything no longer current is refused.

use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::command::Reply;
use crate::daemon::acp::TurnInitiator;
use crate::daemon::actor::{Command, Daemon};
use crate::external_mcp::{
    control::{PermissionResponse, SendMode, SessionMessage},
    Config,
};

impl Daemon {
    /// `session_id`, if it is a stage session the authorized task is running
    /// now. Another task's session reads the same as a finished one.
    async fn external_current_session(
        &mut self,
        config: &Config,
        task_id: &str,
        session_id: &str,
    ) -> Result<(), String> {
        self.external_authorized(config, task_id).await?;
        if !self
            .external_stage_sessions(task_id)
            .contains_key(session_id)
        {
            return Err(
                "that session is not running a stage of this task; read get_task again".into(),
            );
        }
        if self.external_turn(session_id).is_none() {
            return Err("that session is no longer live".into());
        }
        Ok(())
    }

    pub(super) async fn runner_external_permission(
        &mut self,
        config: &Config,
        request: PermissionResponse,
    ) -> Result<Value, String> {
        request.validate()?;
        self.external_current_session(config, &request.task_id, &request.session_id)
            .await?;
        // The worktree decides which paths count as hidden, so judge the same
        // view `get_task` returned.
        let worktree = self
            .tasks
            .get(&request.task_id)
            .and_then(|task| task.worktree.clone());
        let view = self
            .external_permissions(&request.session_id, worktree.as_deref())
            .into_iter()
            .find(|view| view.request_id == request.request_id)
            .ok_or("that permission request is not pending on this session; read get_task again")?;
        let outcome = request.decision.outcome();
        if !view.choices.contains(&outcome) {
            return Err(format!(
                "`{outcome}` is not available for this request: {}",
                view.limitation.unwrap_or("the agent did not offer it")
            ));
        }
        self.answer_session_permission(
            &request.session_id,
            request.request_id.clone(),
            outcome.into(),
        )
        .map_err(|_| "that permission request was already answered")?;
        Ok(json!({
            "task_id": request.task_id,
            "session_id": request.session_id,
            "request_id": request.request_id,
            "decision": outcome,
            "applied": true,
        }))
    }

    /// Replies once the session driver has said whether the interrupt took.
    pub(super) async fn runner_external_message(
        &mut self,
        config: &Config,
        request: SessionMessage,
        reply: Reply<Value>,
    ) {
        match self.external_message(config, &request).await {
            Ok((sent, None)) => {
                let _ = reply.send(Ok(sent));
            }
            Ok((sent, Some(handle))) => {
                // Off the loop, as `session.interrupt` is.
                tokio::spawn(async move {
                    let result = handle.interrupt().await.map(|()| sent).map_err(|error| {
                        let handed = match request.message {
                            Some(_) => ". The message had already been handed to the session; read get_task to see whether it is still queued",
                            None => "",
                        };
                        format!("nothing was interrupted: {error}{handed}")
                    });
                    let _ = reply.send(result);
                });
            }
            Err(error) => {
                let _ = reply.send(Err(error));
            }
        }
    }

    async fn external_message(
        &mut self,
        config: &Config,
        request: &SessionMessage,
    ) -> Result<(Value, Option<crate::daemon::acp::AcpHandle>), String> {
        request.validate()?;
        let session_id = request.session_id.as_str();
        self.external_current_session(config, &request.task_id, session_id)
            .await?;
        let (turn_id, active) = self
            .external_turn(session_id)
            .ok_or("that session is no longer live")?;
        if turn_id != request.turn_id {
            return Err("the session has moved to another turn; read get_task again".into());
        }
        let interrupt = request.mode == SendMode::SendNow;
        if interrupt && !active {
            return Err("no turn is running to interrupt; use mode=queue".into());
        }
        let handle = interrupt
            .then(|| self.sessions.get(session_id).cloned())
            .flatten();
        // A retried queue call must not say the same thing twice.
        let already_waiting = request.message.as_deref().is_some_and(|message| {
            self.tasks.get(session_id).is_some_and(|task| {
                task.queued_prompts
                    .iter()
                    .any(|queued| queued.initiator == "user" && queued.text == message)
            })
        });
        if let Some(message) = request.message.clone().filter(|_| !already_waiting) {
            let (tx, rx) = oneshot::channel();
            self.handle_session_command(Command::SessionPrompt {
                task_id: session_id.to_string(),
                text: message,
                attachments: Vec::new(),
                initiator: TurnInitiator::User,
                peer_message: None,
                reply: tx,
            })
            .await;
            rx.await.map_err(|_| "the message was not accepted")??;
        }
        let unanswered: Vec<String> = self
            .external_permissions(session_id, None)
            .into_iter()
            .map(|view| view.request_id)
            .collect();
        let note = if interrupt {
            "The running turn is cut short, not the task or session. Everything queued by the owner is sent as one turn, and the pipeline takes that turn's result for the stage. Pending permissions were not answered."
        } else if active {
            "Delivered when the running turn ends. The pipeline reads that turn as the stage result and may move on before this message is read; a turn waiting on a permission does not end by itself."
        } else {
            "No turn was running, so it was sent straight away."
        };
        Ok((
            json!({
                "task_id": request.task_id,
                "session_id": session_id,
                "mode": if interrupt { "send_now" } else { "queue" },
                "already_queued": already_waiting,
                "unanswered_permissions": unanswered,
                "note": note,
            }),
            handle,
        ))
    }
}
