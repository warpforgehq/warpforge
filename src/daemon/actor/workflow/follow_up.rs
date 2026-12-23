//! A message to a workflow task whose run has ended continues that task: the
//! task gets a session of its own in the run's checkout, started with what
//! the run did, so corrections land on the run's branch and pull request.

use std::collections::HashMap;

use warpforge_protocol as wire;

use crate::daemon::actor::Daemon;
use crate::daemon::workflow::RunState;
use crate::daemon::worktree::TASK_BRANCH_PREFIX;

impl Daemon {
    /// Start the follow-up session of a workflow task whose run has ended.
    /// @param task_id the workflow task
    /// @param text the person's message
    /// @param attachments the message's attachments
    /// @returns None when `task_id` has no run or already has a session to
    /// resume, else whether the follow-up started
    pub(crate) fn workflow_follow_up(
        &mut self,
        task_id: &str,
        text: &str,
        attachments: Vec<wire::PromptAttachment>,
    ) -> Option<Result<(), String>> {
        let run = self.workflow_runs.get(task_id)?;
        let task = self.tasks.get(task_id)?;
        if task.session_id.is_some() {
            return None;
        }
        if run.is_active() {
            return Some(Err(
                "the pipeline is still running; answer it when it asks, or open a stage".into(),
            ));
        }
        if self.runner_is_finishing(task_id) {
            return Some(Err(
                "the Factory is still delivering this run; send it once it has finished".into(),
            ));
        }
        let (project, agent, model) =
            (task.project.clone(), task.agent.clone(), task.model.clone());
        // Running before the agent's first turn, so no Factory dispatch takes
        // the project folder while the session starts.
        self.mark_task_running(task_id);
        self.start_session(
            task_id,
            &project,
            &agent,
            text,
            true,
            None,
            attachments,
            model,
            HashMap::new(),
        );
        Some(Ok(()))
    }

    /// Why a message to `task_id`, a task whose run ended in the project
    /// folder, cannot go out now. Holds for a fresh, resumed or live session.
    /// @param task_id the task receiving the message
    /// @returns the refusal, or None when it may go out
    pub(crate) fn workflow_follow_up_refusal(&self, task_id: &str) -> Option<String> {
        let run = self.workflow_runs.get(task_id)?;
        let task = self.tasks.get(task_id)?;
        if run.is_active() || task.worktree.is_some() {
            return None;
        }
        self.runner_follow_up_refusal(task_id)
    }

    /// What a follow-up session of an ended run is told before the person's
    /// first message: the run's report, where it ran and what may not happen.
    /// @param task_id the workflow task
    /// @returns the hidden preface, empty for any other task
    pub(crate) fn workflow_follow_up_preface(&self, task_id: &str) -> String {
        let (Some(run), Some(task)) = (self.workflow_runs.get(task_id), self.tasks.get(task_id))
        else {
            return String::new();
        };
        let outcome = match run.state {
            RunState::Done => "finished",
            RunState::Failed => "ended without finishing",
            _ => return String::new(),
        };
        let mut preface = format!(
            "[Warpforge] This task ran the workflow \"{}\", which {outcome}. The person now \
             continues it with you.",
            run.spec.name
        );
        if let Some(report) = run.report.as_deref().filter(|r| !r.trim().is_empty()) {
            preface.push_str(&format!("\n\nThe run's report:\n{report}"));
        }
        let pr = self.runner_pull_request(task_id);
        let pull_note = match pr {
            Some((url, wire::ItemRunOutcome::Merged)) => {
                format!(" The run's pull request {url} was merged.")
            }
            Some((url, wire::ItemRunOutcome::Rejected)) => {
                format!(" The run's pull request {url} was closed without merging.")
            }
            Some((url, _)) => format!(" Its draft pull request is {url}."),
            None => String::new(),
        };
        let task_branch = format!("{TASK_BRANCH_PREFIX}{task_id}");
        let place = if task.worktree.is_some() {
            let mut place = if task.borrows_worktree() {
                "\n\nYou are in the worktree of the task that started the run, where the run \
                 worked; its changes are here beside that task's own. Do not discard changes \
                 you did not make."
                    .to_string()
            } else {
                "\n\nYou are in the run's own worktree; its changes are here.".to_string()
            };
            if let Some(branch) = self.task_branch_name(task_id) {
                place.push_str(&format!(" Branch: {branch}."));
            }
            place.push_str(&pull_note);
            if matches!(pr, Some((_, wire::ItemRunOutcome::Delivered))) {
                place.push_str(
                    " Commit your corrections on this branch; they reach that pull request \
                     when pushed.",
                );
            } else {
                place.push_str(" Make the corrections here.");
            }
            place
        } else if let Some(lease) = self.runner_held_checkout(task_id) {
            format!(
                "\n\nYou are in the project folder, which the Factory left on the run's branch \
                 {} with its changes, waiting for it to be clean before switching it \
                 back to the person's branch. Make the corrections here and do not switch \
                 branches.{pull_note}",
                lease.branch
            )
        } else if task.base_branch.is_some() || pr.is_some() {
            let delivery = if pr.is_some() {
                pull_note
            } else {
                format!(
                    " No pull request was opened; whatever the run committed is on \
                     {task_branch}, and if that branch no longer exists it committed nothing."
                )
            };
            format!(
                "\n\nThe run worked on branch {task_branch}. The Factory has since switched the \
                 project folder back to the person's branch, so the run's changes are not in \
                 this working copy.{delivery} Before you change anything, tell the person and ask \
                 whether to switch to {task_branch}. Never switch branches on your own, and do \
                 not touch changes you did not make."
            )
        } else {
            "\n\nThe run worked in the project folder on the branch that was checked out and \
             left its changes uncommitted there; no pull request was opened. The person may \
             have committed, switched or changed things since, so check git status before \
             relying on them. Do not switch branches or discard changes you did not make."
                .to_string()
        };
        preface.push_str(&place);
        preface.push_str(match pr {
            Some(_) => "\n\nDo not open another pull request and do not start the workflow again.",
            None => "\n\nDo not start the workflow again.",
        });
        preface.push_str("\n\n");
        preface
    }

    /// The branch of the worktree the task works in, when it has one.
    fn task_branch_name(&self, task_id: &str) -> Option<String> {
        let task = self.tasks.get(task_id)?;
        let owner = task.worktree_owner()?;
        let manager = self.worktrees.get(&task.project)?;
        manager.get(owner).map(|wt| wt.branch.clone())
    }
}
