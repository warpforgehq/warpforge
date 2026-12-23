//! Delegated work runs in its lead's worktree without owning it (ADR 0041):
//! who may borrow it, and what happens to borrowers when it goes away.

use std::path::Path;

use crate::daemon::actor::{Daemon, Event};
use crate::daemon::task::TaskStatus;
use crate::daemon::workflow::WorkflowOutcome;

/// Tags `spawn_agent` and a local `spawn_workflow` put on what they start.
const DELEGATED_TAGS: [&str; 2] = ["subagent", "workflow-subagent"];

impl Daemon {
    /// The worktree a new delegated task works in: its lead's. Taken from the
    /// lead's own record, never from the request.
    /// @param project the new task's project
    /// @param parent the task that starts it
    /// @param tags the new task's tags
    /// @returns the lead's worktree, or None when the task runs elsewhere
    pub(crate) fn delegated_worktree(
        &self,
        project: &str,
        parent: Option<&str>,
        tags: &[String],
    ) -> Option<String> {
        if !tags
            .iter()
            .any(|tag| DELEGATED_TAGS.contains(&tag.as_str()))
        {
            return None;
        }
        let lead = self.tasks.get(parent?)?;
        if lead.project != project || !self.session_bridge_mode(&lead.id).is_orchestrator() {
            return None;
        }
        lead.worktree.clone()
    }

    /// Why a borrower cannot take a turn: the worktree it shares was removed,
    /// and it must not move to the project folder instead.
    /// @param task_id the task about to start or take a prompt
    /// @returns the refusal, or None
    pub(crate) fn borrowed_worktree_refusal(&self, task_id: &str) -> Option<String> {
        let task = self.tasks.get(task_id)?;
        if !task.borrows_worktree() || Path::new(task.worktree.as_deref()?).is_dir() {
            return None;
        }
        Some(
            "the worktree this task shared with the task that started it is gone, so it cannot \
             continue; start the work again from a new task"
                .into(),
        )
    }

    /// A borrower changed a file. Its lead counts the change too: bulk
    /// cleanup keeps a worktree only while its owner records changes.
    /// @param task_id the task that wrote the file
    pub(crate) fn lent_worktree_changed(&mut self, task_id: &str) {
        let Some(owner) = self
            .tasks
            .get(task_id)
            .filter(|task| task.borrows_worktree())
            .and_then(|task| task.worktree_owner())
            .map(str::to_string)
        else {
            return;
        };
        if let Some(lead) = self
            .tasks
            .get_mut(&owner)
            .filter(|lead| lead.workflow_run.is_none())
        {
            lead.files_changed += 1;
            let updated = lead.clone();
            self.persist(&updated);
            self.emit(Event::TaskUpdated(updated));
        }
    }

    /// Stop everything other tasks run in `owner`'s worktree, before it is
    /// removed. Does nothing for a task that owns no worktree.
    /// @param owner the task whose worktree goes away
    pub(crate) async fn stop_worktree_borrowers(&mut self, owner: &str) {
        let Some(task) = self.tasks.get(owner).filter(|t| !t.borrows_worktree()) else {
            return;
        };
        if task.worktree.is_none() {
            return;
        }
        let borrowers: Vec<String> = self
            .tasks
            .values()
            .filter(|t| t.id != task.id && t.project == task.project)
            .filter(|t| t.worktree == task.worktree)
            .map(|t| t.id.clone())
            .collect();
        for id in &borrowers {
            if self.workflow_is_active(id) {
                let _ = self.workflow_finalize(id, WorkflowOutcome::Stopped).await;
            }
        }
        for id in borrowers {
            for terminal_id in self.agents.kill_for_task(&id) {
                self.emit(Event::AgentExited { id: terminal_id });
            }
            if let Some(handle) = self.drop_session(&id) {
                let _ = handle.cancel_and_wait().await;
            }
            self.pending_session_starts.remove(&id);
            self.pending_resume.remove(&id);
            self.drop_pending_permissions(&id);
            if let Some(task) = self
                .tasks
                .get_mut(&id)
                .filter(|t| t.status == TaskStatus::Running)
            {
                task.set_status(TaskStatus::Interrupted);
                let updated = task.clone();
                self.persist(&updated);
                self.emit(Event::TaskUpdated(updated));
            }
        }
    }
}
