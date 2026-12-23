//! Shared-checkout descendants attribute branch ownership to their root task.
use super::actor::advisor::ADVISOR_ORIGIN;
use super::task::{Task, TaskStatus};
use std::collections::HashSet;

/// Resolve ownership without crossing a project or checkout boundary.
/// @param task task whose branch ownership is being resolved
/// @param lookup task lookup in the current snapshot
/// @returns the root owner, or the last reachable task for a broken parent chain
pub(crate) fn root_owner<'a>(
    task: &'a Task,
    lookup: impl Fn(&str) -> Option<&'a Task>,
) -> &'a Task {
    let mut owner = task;
    let mut seen = HashSet::new();
    while (owner.worktree.is_none() || owner.borrows_worktree()) && seen.insert(&owner.id) {
        let Some(parent) = owner.parent_task_id.as_deref().and_then(&lookup) else {
            break;
        };
        if parent.project != task.project || parent.worktree != task.worktree {
            break;
        }
        owner = parent;
    }
    owner
}

/// Whether `task`'s worktree may be removed or merged now: neither its own
/// agent, its advisor nor one that borrows the worktree may be mid-turn.
/// @param task the task whose checkout is about to change
/// @param tasks every task of the current snapshot
/// @returns the refusal, or None when the checkout is idle
pub(crate) fn checkout_busy<'a>(
    task: &Task,
    tasks: impl IntoIterator<Item = &'a Task>,
) -> Option<&'static str> {
    let shares = |other: &Task| {
        other.id == task.id
            || (other.origin.as_deref() == Some(ADVISOR_ORIGIN)
                && other.parent_task_id.as_deref() == Some(task.id.as_str()))
            || (task.worktree.is_some()
                && other.worktree == task.worktree
                && other.project == task.project)
    };
    tasks
        .into_iter()
        .any(|other| other.status == TaskStatus::Running && shares(other))
        .then_some("wait for the agent to finish its turn")
}
