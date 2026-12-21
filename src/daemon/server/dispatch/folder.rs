//! Server dispatcher topic: the branch a task in the project folder starts on.

use std::path::Path;

use serde_json::json;
use tokio::sync::oneshot;
use warpforge_protocol as wire;

use crate::daemon::actor::runner::{switch_folder, FolderStart, RunnerCommand};
use crate::daemon::actor::{Command, DaemonHandle};
use crate::daemon::pull_status::PullTarget;
use crate::daemon::server::util::project_path;

/// A project folder reserved for a branch switch. [`Reserved::release`] frees
/// it in order with later requests; dropping it unreleased, as a cancelled
/// request does, frees it from a spawned task.
pub(super) struct Reserved {
    handle: DaemonHandle,
    project: Option<String>,
}

impl Reserved {
    /// Free the folder before this request answers.
    pub(super) async fn release(mut self) {
        if let Some(project) = self.project.take() {
            self.handle
                .send(Command::Runner(RunnerCommand::FolderRelease { project }))
                .await;
        }
    }
}

impl Drop for Reserved {
    fn drop(&mut self) {
        let Some(project) = self.project.take() else {
            return;
        };
        let handle = self.handle.clone();
        tokio::spawn(async move {
            handle
                .send(Command::Runner(RunnerCommand::FolderRelease { project }))
                .await;
        });
    }
}

/// Switch `project`'s folder as New Task asked, before the task exists.
/// @param handle the daemon
/// @param project the project whose folder switches
/// @param pick the branch the person saw and the one they chose
/// @returns where the task starts, and the reservation to hold until it exists
pub(super) async fn switch_for_task(
    handle: &DaemonHandle,
    project: &str,
    pick: wire::CheckoutBranch,
) -> Result<(FolderStart, Reserved), wire::RpcError> {
    let conflict = |message: String| wire::RpcError {
        code: wire::ErrorCode::Conflict,
        message,
    };
    let (tx, rx) = oneshot::channel();
    handle
        .send(Command::Runner(RunnerCommand::FolderReserve {
            project: project.to_string(),
            reply: tx,
        }))
        .await;
    let path = rx
        .await
        .unwrap_or_else(|_| Err("daemon dropped the reply".into()))
        .map_err(conflict)?;
    let reserved = Reserved {
        handle: handle.clone(),
        project: Some(project.to_string()),
    };
    let task_id = crate::daemon::task::new_task_id();
    match switch_folder(Path::new(&path), pick.from.as_deref(), &pick.to, &task_id).await {
        Ok(start) => Ok((start, reserved)),
        Err(message) => {
            reserved.release().await;
            Err(conflict(message))
        }
    }
}

/// The pull request GitHub knows for `branch`, or null when there is none or
/// it cannot be asked.
pub(super) async fn branch_pull(
    handle: &DaemonHandle,
    project: String,
    branch: String,
) -> Result<serde_json::Value, wire::RpcError> {
    let path = project_path(handle, &project).await?;
    if branch.is_empty() || matches!(branch.as_str(), "main" | "master") {
        return Ok(json!(null));
    }
    let target = PullTarget {
        worktree: path,
        base_branch: None,
        head: Some(branch),
    };
    let pull = handle.pulls.lookup(target).await.unwrap_or(None);
    Ok(json!(pull))
}
