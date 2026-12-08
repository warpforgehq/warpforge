//! Read-only projection of the native Factory scheduler admission state.

use serde_json::{json, Value};
use tokio::sync::oneshot;
use warpforge_protocol::{RunnerEntryState, WorkflowWaitKind};

use crate::daemon::{actor::runner::RunnerCommand, Command, DaemonHandle};

use super::{config::Config, tasks::TAG};

pub(super) async fn queue_diagnostics(
    handle: &DaemonHandle,
    config: &Config,
) -> Result<Value, String> {
    let (reply, result) = oneshot::channel();
    handle
        .send(Command::Runner(RunnerCommand::Status {
            project: config.project.clone(),
            reply,
        }))
        .await;
    let status = result
        .await
        .map_err(|_| "Warpforge stopped before replying")??;
    let running: std::collections::HashSet<_> = status
        .entries
        .iter()
        .filter(|entry| entry.state == RunnerEntryState::Running)
        .map(|entry| entry.task_id.as_str())
        .collect();
    let snapshot = handle.snapshot().await;
    let paused_workflows_occupying_slots: Vec<_> = snapshot
        .tasks
        .iter()
        .filter(|task| {
            task.project == config.project
                && task.tags.iter().any(|tag| tag == TAG)
                && running.contains(task.id.as_str())
                && task
                    .workflow_run
                    .as_ref()
                    .and_then(|run| run.waiting.as_ref())
                    .is_some_and(|waiting| waiting.kind == WorkflowWaitKind::Paused)
        })
        .map(|task| {
            let waiting = task
                .workflow_run
                .as_ref()
                .unwrap()
                .waiting
                .as_ref()
                .unwrap();
            json!({
                "task_id": task.id,
                "stage": task.workflow_run.as_ref().map(|run| run.stage),
                "pause_reason": waiting.pause_reason,
            })
        })
        .collect();
    Ok(json!({
        "native_status": status,
        "paused_workflows_occupying_slots": paused_workflows_occupying_slots,
    }))
}
