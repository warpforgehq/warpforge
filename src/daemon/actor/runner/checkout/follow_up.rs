//! What a follow-up session of an ended project-folder run may do while the
//! Factory uses or holds that folder.

use super::folder::Occupant;
use warpforge_protocol as wire;

use crate::daemon::actor::Daemon;

impl Daemon {
    /// Why the follow-up session of `task_id`, an ended run in the project
    /// folder, cannot take a message now. Its own held checkout is allowed.
    /// @param task_id the task whose run ended
    /// @returns the refusal, or None when the folder is free for it
    pub(crate) fn runner_follow_up_refusal(&self, task_id: &str) -> Option<String> {
        let project = &self.tasks.get(task_id)?.project;
        match self.folder_occupant(project, Some(task_id))? {
            Occupant::Lease(lease) => {
                let own = lease.task_id == task_id;
                match lease.state {
                    wire::CheckoutLeaseState::Held if own => None,
                    wire::CheckoutLeaseState::Held => Some(format!(
                        "another Factory task holds this project folder: {}",
                        lease.held_reason.as_deref().unwrap_or(&lease.branch)
                    )),
                    _ if own => Some(
                        "the Factory is switching this project folder back; send it once that \
                         has finished"
                            .into(),
                    ),
                    _ => Some(
                        "another Factory task is using this project folder; send it once that \
                         run has finished"
                            .into(),
                    ),
                }
            }
            Occupant::FactoryRun => Some(
                "another Factory task is running in this project folder; send it once that \
                 run has finished"
                    .into(),
            ),
            Occupant::Switching => self.runner_folder_busy(project),
            // A follow-up doesn't switch branches. Its lead or another local
            // workflow may be working in this same checkout.
            Occupant::Task(_) | Occupant::Workflow(_) => None,
        }
    }

    /// The held checkout that belongs to this task, if any.
    pub(crate) fn runner_held_checkout(&self, task_id: &str) -> Option<&wire::CheckoutLease> {
        let task = self.tasks.get(task_id)?;
        self.runner.leases.get(&task.project).filter(|lease| {
            lease.task_id == task_id && lease.state == wire::CheckoutLeaseState::Held
        })
    }
}
