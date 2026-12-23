use crate::daemon::actor::{Command, Daemon};

impl Daemon {
    pub(crate) async fn handle_workflow_command(&mut self, cmd: Command) {
        match cmd {
            Command::CreateWorkflowTask {
                project,
                prompt,
                agent,
                tags,
                worktree,
                worktree_base,
                workflow,
                attachments,
                default_model,
                include_runtime_context,
                config_overrides,
                parent_task_id,
                backlog_item_id,
                reply,
            } => {
                if let Some(reason) = (!worktree)
                    .then(|| self.runner_folder_busy(&project))
                    .flatten()
                {
                    let _ = reply.send(Err(reason));
                    return;
                }
                let result = self
                    .workflow_create(
                        project,
                        prompt,
                        agent,
                        tags,
                        worktree,
                        worktree_base,
                        workflow,
                        attachments,
                        default_model,
                        include_runtime_context,
                        config_overrides,
                        parent_task_id,
                        backlog_item_id,
                        None,
                    )
                    .await;
                let _ = reply.send(result);
            }
            Command::WorkflowPause { task, reply } => {
                let _ = reply.send(self.workflow_pause(&task));
            }
            Command::WorkflowResume { task, note, reply } => {
                let _ = reply.send(self.workflow_resume(&task, note).await);
            }
            Command::WorkflowReply {
                task,
                message,
                barrier_id,
                reply,
            } => {
                let _ = reply.send(self.workflow_reply(&task, message, barrier_id).await);
            }
            Command::WorkflowDecide {
                task,
                decision,
                rounds,
                note,
                barrier_id,
                reply,
            } => {
                let _ = reply.send(
                    self.workflow_decide(&task, decision, rounds, note, barrier_id)
                        .await,
                );
            }
            Command::WorkflowKeepEvidence {
                task_id,
                mime,
                reply,
            } => {
                let _ = reply.send(self.workflow_keep_evidence(&task_id, &mime));
            }

            other => self.handle_textgen_command(other).await,
        }
    }
}
