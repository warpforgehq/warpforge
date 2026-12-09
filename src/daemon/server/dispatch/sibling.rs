//! Git and diff RPCs on a repository from the task's space snapshot
//! (ADR 0034, phase 2). A sibling is the owner's main checkout, not the
//! task's, so these run beside the actor and never report back to the task.

use serde_json::json;
use tokio::sync::oneshot;
use warpforge_protocol as wire;

use crate::daemon::actor::spaces::SpaceCommand;
use crate::daemon::actor::{Command, DaemonHandle};
use crate::daemon::diff;

/// The stored realpath of the snapshot repository `repo` names for this task.
pub(super) async fn root(
    handle: &DaemonHandle,
    task_id: &str,
    repo: &str,
) -> Result<String, wire::RpcError> {
    let (tx, rx) = oneshot::channel();
    let command = SpaceCommand::TaskRepos {
        task_id: task_id.to_owned(),
        reply: tx,
    };
    handle.send(Command::Spaces(command)).await;
    let Some(repos) = rx.await.ok().flatten() else {
        return Err(wire::RpcError {
            code: wire::ErrorCode::NotFound,
            message: format!("no task {task_id}"),
        });
    };
    let found = crate::daemon::spaces::snapshot_repo(&repos, repo).await;
    found.map_err(|message| wire::RpcError {
        code: wire::ErrorCode::InvalidRequest,
        message,
    })
}

pub(super) async fn diff_get(
    handle: &DaemonHandle,
    task_id: String,
    repo: String,
    include_ignored: bool,
) -> Result<serde_json::Value, wire::RpcError> {
    let root = root(handle, &task_id, &repo).await?;
    to_value(diff::task_diff(&root, task_id, include_ignored).await)
}

pub(super) async fn resolve_hunk(
    handle: &DaemonHandle,
    task_id: String,
    repo: String,
    file: String,
    hunk_index: u32,
    resolution: wire::HunkResolution,
) -> Result<serde_json::Value, wire::RpcError> {
    let root = root(handle, &task_id, &repo).await?;
    relative(std::slice::from_ref(&file))?;
    if resolution == wire::HunkResolution::Reject {
        diff::reject_hunk(&root, &file, hunk_index)
            .await
            .map_err(internal)?;
    }
    Ok(json!(null))
}

pub(super) async fn file_contents(
    handle: &DaemonHandle,
    task_id: String,
    repo: String,
    path: String,
) -> Result<serde_json::Value, wire::RpcError> {
    let root = root(handle, &task_id, &repo).await?;
    match diff::file_doc(&root, &path).await {
        Ok(doc) => to_value(doc),
        Err(e) => Err(wire::RpcError {
            code: wire::ErrorCode::NotFound,
            message: format!("cannot read {path}: {e}"),
        }),
    }
}

pub(super) async fn commit(
    handle: &DaemonHandle,
    task_id: String,
    repo: String,
    message: String,
    files: Option<Vec<String>>,
    amend: bool,
) -> Result<serde_json::Value, wire::RpcError> {
    let root = root(handle, &task_id, &repo).await?;
    if let Some(files) = &files {
        relative(files)?;
    }
    diff::commit(&root, &message, files.as_deref(), amend)
        .await
        .map_err(internal)?;
    Ok(json!(null))
}

pub(super) async fn add(
    handle: &DaemonHandle,
    task_id: String,
    repo: String,
    paths: Vec<String>,
) -> Result<serde_json::Value, wire::RpcError> {
    let root = root(handle, &task_id, &repo).await?;
    relative(&paths)?;
    diff::stage_paths(&root, &paths).await.map_err(internal)?;
    Ok(json!(null))
}

pub(super) async fn status(
    handle: &DaemonHandle,
    task_id: String,
    repo: String,
) -> Result<serde_json::Value, wire::RpcError> {
    let root = root(handle, &task_id, &repo).await?;
    let status = handle
        .explorer
        .status
        .status(&root)
        .await
        .map_err(|e| internal(format!("git status failed: {e}")))?;
    to_value(&*status)
}

pub(super) async fn last_commit_message(
    handle: &DaemonHandle,
    task_id: String,
    repo: String,
) -> Result<serde_json::Value, wire::RpcError> {
    let root = root(handle, &task_id, &repo).await?;
    let message = diff::last_commit_message(&root).await.map_err(internal)?;
    Ok(json!({ "message": message }))
}

fn relative(paths: &[String]) -> Result<(), wire::RpcError> {
    paths
        .iter()
        .try_for_each(|path| diff::validate_relative_path(path))
        .map_err(|e| wire::RpcError {
            code: wire::ErrorCode::InvalidRequest,
            message: e.to_string(),
        })
}

fn internal(e: impl std::fmt::Display) -> wire::RpcError {
    wire::RpcError {
        code: wire::ErrorCode::Internal,
        message: e.to_string(),
    }
}

fn to_value(value: impl serde::Serialize) -> Result<serde_json::Value, wire::RpcError> {
    serde_json::to_value(value).map_err(internal)
}
