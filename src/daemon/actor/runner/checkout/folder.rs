//! New Task's branch switch of the project folder. A switch reserves the
//! folder on the loop, so no Factory run takes it meanwhile, and runs its git
//! off the loop. Nothing here stashes, resets or discards: a folder with
//! uncommitted work, or with an agent at work in it, is refused.

use std::path::Path;

use warpforge_protocol as wire;

use super::git::{busy, current_branch, git, Busy};
use crate::daemon::actor::transcript::PendingSessionStart;
use crate::daemon::actor::Daemon;
use crate::daemon::task::{Task, TaskStatus};

/// Where a task New Task switched the project folder for starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FolderStart {
    /// The id the task is created with; a fresh branch is named after it.
    pub task_id: String,
    /// The branch the folder is on now.
    pub branch: String,
    /// Origin's default branch a fresh branch forked from; `None` for an
    /// existing branch.
    pub base: Option<String>,
}

const IN_A_WORKTREE: &str = "or start the task in a worktree";

pub(super) enum Occupant<'a> {
    Lease(&'a wire::CheckoutLease),
    Switching,
    FactoryRun,
    Task(&'a Task),
    Workflow(&'a Task),
}

impl Daemon {
    /// Factory entries cover their stage tasks. Include active local pipelines
    /// between stages too, even when no agent has a turn in progress.
    pub(super) fn folder_occupant(
        &self,
        project: &str,
        except_task: Option<&str>,
    ) -> Option<Occupant<'_>> {
        if let Some(lease) = self.runner.leases.get(project) {
            return Some(Occupant::Lease(lease));
        }
        if self.runner.folder_switching.contains(project) {
            return Some(Occupant::Switching);
        }
        if self.runner.entries.values().any(|e| {
            e.project == project
                && Some(e.task_id.as_str()) != except_task
                && e.resolved_location == Some(wire::RunLocation::Checkout)
                && matches!(
                    e.state,
                    wire::RunnerEntryState::Running | wire::RunnerEntryState::Delivering
                )
        }) {
            return Some(Occupant::FactoryRun);
        }
        let in_folder = |task: &Task| {
            task.project == project
                && Some(task.id.as_str()) != except_task
                && self.works_in_project_folder(task)
                && !self.runner_owns_task(task)
        };
        if let Some(task) = self
            .tasks
            .values()
            .find(|t| t.status == TaskStatus::Running && in_folder(t))
        {
            return Some(Occupant::Task(task));
        }
        self.workflow_runs
            .iter()
            .filter(|(_, run)| run.is_active())
            .find_map(|(id, _)| self.tasks.get(id).filter(|task| in_folder(task)))
            .map(Occupant::Workflow)
    }

    /// Reserve `project`'s folder for a branch switch, or say why it is busy.
    /// @param project the project whose folder New Task switches
    /// @returns the folder's path
    pub(crate) fn runner_folder_reserve(&mut self, project: &str) -> Result<String, String> {
        let path = self
            .project_path(project)
            .ok_or_else(|| format!("unknown project {project}"))?;
        if let Some(occupant) = self.folder_occupant(project, None) {
            return Err(match occupant {
                Occupant::Switching => {
                    "another new task is switching your project folder's branch — try again \
                     in a moment"
                        .into()
                }
                Occupant::Lease(lease) if lease.state == wire::CheckoutLeaseState::Held => {
                    Self::checkout_held_reason(lease)
                }
                Occupant::Lease(_) | Occupant::FactoryRun => format!(
                    "a Factory task is using your project folder — wait until it finishes, \
                     {IN_A_WORKTREE}"
                ),
                Occupant::Task(task) => format!(
                    "“{}” is working in your project folder — wait for its turn to end, \
                     {IN_A_WORKTREE}",
                    task.title
                ),
                Occupant::Workflow(task) => format!(
                    "the workflow “{}” is running in your project folder — wait until it \
                     finishes, {IN_A_WORKTREE}",
                    task.title
                ),
            });
        }
        self.runner.folder_switching.insert(project.to_string());
        Ok(path)
    }

    /// The switch reserved by [`Self::runner_folder_reserve`] is over.
    /// @param project the project whose folder was reserved
    pub(crate) fn runner_folder_release(&mut self, project: &str) {
        self.runner.folder_switching.remove(project);
        let held: Vec<String> = self
            .runner
            .folder_held
            .iter()
            .filter(|id| self.tasks.get(*id).is_none_or(|t| t.project == project))
            .cloned()
            .collect();
        for task_id in held {
            self.runner.folder_held.remove(&task_id);
            if let Some(start) = self.pending_session_starts.remove(&task_id) {
                self.start_pending_session(&task_id, start);
            }
        }
    }

    /// Why no turn may begin in `task_id`'s checkout now: it is the project
    /// folder, and New Task is switching its branch.
    /// @param task_id the task about to take a prompt
    /// @returns the refusal, or None
    pub(crate) fn runner_folder_busy_for(&self, task_id: &str) -> Option<String> {
        let task = self.tasks.get(task_id)?;
        (self.works_in_project_folder(task) && task.kind.is_task())
            .then(|| self.runner_folder_busy(&task.project))
            .flatten()
    }

    /// @param project a project about to start work in its folder
    /// @returns why it cannot now, or None
    pub(crate) fn runner_folder_busy(&self, project: &str) -> Option<String> {
        self.runner.folder_switching.contains(project).then(|| {
            "your project folder is switching to another branch for a new task — try again in \
             a moment"
                .to_string()
        })
    }

    /// Hold the first turn of a new task in a folder New Task is switching;
    /// it starts on release. Cancel and delete drop the pending start.
    /// @param task_id the new task, already in the project folder
    /// @param start its first turn
    /// @returns the start back when the folder is free
    pub(crate) fn runner_folder_hold_start(
        &mut self,
        task_id: &str,
        start: PendingSessionStart,
    ) -> Option<PendingSessionStart> {
        if self.runner_folder_busy_for(task_id).is_none() {
            return Some(start);
        }
        self.pending_session_starts
            .insert(task_id.to_string(), start);
        self.runner.folder_held.insert(task_id.to_string());
        None
    }

    /// Give the task New Task switched the folder for its id. A fresh branch
    /// is the task's own from the start, so it inherits no other branch's pull
    /// request and its keepers read only its own commits.
    /// @param task the task being created
    /// @param start where the switch left the folder
    pub(crate) fn start_on_folder_branch(task: &mut Task, start: FolderStart) {
        task.id = start.task_id;
        if let Some(base) = start.base {
            task.base_branch = Some(base);
            let mut keepers = task.keepers.clone().unwrap_or_default();
            keepers.branch = Some(start.branch);
            task.keepers = Some(keepers);
        }
    }
}

/// Switch the project folder for a new task, only while git is idle there,
/// nothing is uncommitted, and it is still on the branch New Task showed.
/// @param repo the project folder
/// @param from the branch the person saw checked out; `None` for a detached HEAD
/// @param to where to switch
/// @param task_id the new task's id, which names a fresh branch
/// @returns where the task starts, or why the folder was left alone
pub(crate) async fn switch_folder(
    repo: &Path,
    from: Option<&str>,
    to: &wire::CheckoutTarget,
    task_id: &str,
) -> Result<FolderStart, String> {
    let before = idle_on(repo, from).await?;
    let (branch, base) = match to {
        wire::CheckoutTarget::Existing { branch } => {
            let local = format!("refs/heads/{branch}");
            if branch.starts_with('-')
                || git(repo, &["show-ref", "--verify", "--quiet", &local])
                    .await
                    .is_err()
            {
                return Err(format!(
                    "there is no local branch named '{branch}' — pick the branch again"
                ));
            }
            if from != Some(branch.as_str()) {
                git(repo, &["switch", "--quiet", "--no-guess", branch])
                    .await
                    .map_err(|e| {
                        format!("could not switch your project folder to {branch}: {e}")
                    })?;
            }
            (branch.clone(), None)
        }
        wire::CheckoutTarget::Fresh => {
            if git(repo, &["remote", "get-url", "origin"]).await.is_err() {
                return Err(
                    "your project has no 'origin' remote to start a new branch from — \
                            pick an existing branch instead"
                        .into(),
                );
            }
            let default = crate::daemon::worktree::fetch_origin_default(repo)
                .await
                .map_err(|e| format!("could not fetch origin's default branch: {e:#}"))?;
            if idle_on(repo, from).await? != before {
                return Err(
                    "your project folder changed while the new branch was prepared — \
                            check it and start again"
                        .into(),
                );
            }
            let branch = format!("{}{task_id}", crate::daemon::worktree::TASK_BRANCH_PREFIX);
            let start = format!("origin/{default}");
            git(
                repo,
                &["switch", "--quiet", "--no-track", "-c", &branch, &start],
            )
            .await
            .map_err(|e| format!("could not create {branch} in your project folder: {e}"))?;
            (branch, Some(default))
        }
    };
    Ok(FolderStart {
        task_id: task_id.to_string(),
        branch,
        base,
    })
}

/// The folder's HEAD, when git is idle there, the tree is clean, and it is on
/// `from`.
async fn idle_on(repo: &Path, from: Option<&str>) -> Result<String, String> {
    match busy(repo).await? {
        Some(Busy::Changes) => {
            return Err(
                "your project folder has uncommitted changes or untracked files — \
                        commit or stash them first, or start the task in a worktree"
                    .into(),
            )
        }
        Some(Busy::Operation(what)) => {
            return Err(format!(
                "{what} is in progress in your project folder — finish or abort it first"
            ))
        }
        None => {}
    }
    let now = current_branch(repo).await;
    if now.as_deref() != from {
        let on = |b: Option<&str>| b.map_or("a detached HEAD".to_string(), str::to_string);
        return Err(format!(
            "your project folder is on {} now, not {} — check the branch and start again",
            on(now.as_deref()),
            on(from)
        ));
    }
    git(repo, &["rev-parse", "HEAD"])
        .await
        .map_err(|_| "your project folder has no commit yet".to_string())
}
