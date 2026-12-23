//! Server dispatcher topic: orchestration.

use crate::daemon::actor::advisor::ADVISOR_ORIGIN;
use crate::daemon::actor::DaemonHandle;
use crate::daemon::wire as wireconv;
use serde_json::json;
use warpforge_protocol as wire;

pub(super) async fn orchestrator_read_inbox(
    handle: &DaemonHandle,
    parent_task_id: String,
) -> Result<serde_json::Value, wire::RpcError> {
    let results = handle.read_inbox(&parent_task_id).await;
    Ok(json!({ "results": results }))
}

pub(super) async fn orchestrator_list_agents(
    handle: &DaemonHandle,
    parent_task_id: String,
    project: Option<String>,
) -> Result<serde_json::Value, wire::RpcError> {
    if parent_task_id.trim().is_empty() {
        return Err(wire::RpcError {
            code: wire::ErrorCode::InvalidRequest,
            message: "parent_task_id must not be empty".into(),
        });
    }
    let tasks = handle.tasks().await;
    let worktree = tasks
        .iter()
        .find(|task| task.id == parent_task_id)
        .and_then(|task| task.worktree.clone());
    let agents: Vec<wire::TaskInfo> = tasks
        .into_iter()
        .filter(|task| {
            task.parent_task_id.as_deref() == Some(parent_task_id.as_str())
                && task.origin.as_deref() != Some(ADVISOR_ORIGIN)
                && project
                    .as_deref()
                    .is_none_or(|project| task.project == project)
        })
        .map(|task| wireconv::task_info(&task))
        .collect();
    Ok(json!({ "agents": agents, "worktree": worktree }))
}
