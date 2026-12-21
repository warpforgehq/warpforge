//! What a follow-up session of an ended project-folder run may do while the
//! Factory uses or holds that folder.

use warpforge_protocol as wire;

use crate::daemon::actor::Daemon;

impl Daemon {
    /// Why the follow-up session of `task_id`, an ended run in the project
    /// folder, cannot take a message now. Its own held checkout is allowed.
    /// @param task_id the task whose run ended
    /// @returns the refusal, or None when the folder is free for it
    pub(crate) fn runner_follow_up_refusal(&self, task_id: &str) -> Option<String> {
        let project = self.tasks.get(task_id)?.project.clone();
        if let Some(lease) = self.runner.leases.get(&project) {
            let own = lease.task_id == task_id;
            return match lease.state {
                wire::CheckoutLeaseState::Held if own => None,
                wire::CheckoutLeaseState::Held => Some(format!(
                    "another Factory task holds this project folder: {}",
                    lease.held_reason.as_deref().unwrap_or(&lease.branch)
                )),
                _ if own => Some(
                    "the Factory is switching this project folder back; send it once that has \
                     finished"
                        .into(),
                ),
                _ => Some(
                    "another Factory task is using this project folder; send it once that run \
                     has finished"
                        .into(),
                ),
            };
        }
        self.runner
            .entries
            .values()
            .any(|e| {
                e.project == project
                    && e.task_id != task_id
                    && e.resolved_location == Some(wire::RunLocation::Checkout)
                    && matches!(
                        e.state,
                        wire::RunnerEntryState::Running | wire::RunnerEntryState::Delivering
                    )
            })
            .then(|| {
                "another Factory task is running in this project folder; send it once that run \
                 has finished"
                    .into()
            })
    }

    /// @param task_id a Factory task
    /// @returns the branch its held lease left the project folder on
    pub(crate) fn runner_held_branch(&self, task_id: &str) -> Option<String> {
        self.runner
            .leases
            .values()
            .find(|l| l.task_id == task_id && l.state == wire::CheckoutLeaseState::Held)
            .map(|l| l.branch.clone())
    }
}
