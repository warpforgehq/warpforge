use crate::daemon::actor::{Command, Daemon};

const LOCAL_RUN_BORROWS: &str = "this task works in its own worktree, and a workflow without a \
pull request runs there too; omit run_location, or set pull_request to use the Factory";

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
                let borrowed = self.delegated_worktree(&project, parent_task_id.as_deref(), &tags);
                if worktree && borrowed.is_some() {
                    let _ = reply.send(Err(LOCAL_RUN_BORROWS.into()));
                    return;
                }
                if let Some(reason) = (!worktree && borrowed.is_none())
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
                        borrowed,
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
