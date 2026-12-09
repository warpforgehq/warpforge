//! Server dispatcher topic: keepers (`keepers.*`, ADR 0030).

use std::path::Path;

use serde_json::json;
use tokio::sync::oneshot;
use warpforge_protocol as wire;

use crate::daemon::actor::{Command, DaemonHandle, KeeperCommand};
use crate::daemon::keepers::{read_keeper_file, save_keeper_file};
use crate::daemon::server::util::project_path;

pub(super) async fn keepers(
    handle: &DaemonHandle,
    method: wire::Method,
) -> Result<serde_json::Value, wire::RpcError> {
    match method {
        wire::Method::KeepersList { project } => {
            let path = project_path(handle, &project).await?;
            let keepers = tokio::task::spawn_blocking(move || {
                crate::daemon::keepers::list_keepers(std::path::Path::new(&path))
            })
            .await
            .unwrap_or_default();
            let presets = crate::daemon::keepers::list_presets();
            Ok(json!({ "keepers": keepers, "presets": presets }))
        }
        wire::Method::KeepersRead { project, keeper_id } => {
            let path = project_path(handle, &project).await?;
            blocking(move || {
                let file = read_keeper_file(Path::new(&path), &keeper_id)?;
                Ok(json!(file))
            })
            .await
        }
        wire::Method::KeepersSave(request) => {
            let path = project_path(handle, &request.project).await?;
            blocking(move || {
                let fingerprint = save_keeper_file(Path::new(&path), &request)?;
                Ok(json!({ "fingerprint": fingerprint }))
            })
            .await
        }
        wire::Method::KeepersState { task_id } => {
            ask(
                handle,
                wire::ErrorCode::NotFound,
                |reply| KeeperCommand::State { task_id, reply },
                |state| json!(state),
            )
            .await
        }
        wire::Method::KeepersDismiss {
            task_id,
            finding_id,
            reason,
        } => {
            ack(handle, |reply| KeeperCommand::Dismiss {
                task_id,
                finding_id,
                reason,
                reply,
            })
            .await
        }
        wire::Method::KeepersAcceptReply {
            task_id,
            finding_id,
        } => {
            ack(handle, |reply| KeeperCommand::AcceptReply {
                task_id,
                finding_id,
                reply,
            })
            .await
        }
        wire::Method::KeepersDecide {
            task_id,
            keeper_id,
            decision,
            rounds,
            note,
        } => {
            ack(handle, |reply| KeeperCommand::Decide {
                task_id,
                keeper_id,
                decision,
                rounds,
                note,
                reply,
            })
            .await
        }
        wire::Method::KeepersSetSwitch {
            task_id,
            keeper_id,
            on,
        } => {
            ack(handle, |reply| KeeperCommand::SetSwitch {
                task_id,
                keeper_id,
                on,
                reply,
            })
            .await
        }
        wire::Method::KeepersSendFindings { task_id, keeper_id } => {
            ack(handle, |reply| KeeperCommand::SendFindings {
                task_id,
                keeper_id,
                reply,
            })
            .await
        }
        wire::Method::KeepersCheckReady { task_id } => {
            ask(
                handle,
                wire::ErrorCode::InvalidRequest,
                |reply| KeeperCommand::CheckReady { task_id, reply },
                |(head, started)| json!({ "head": head, "started": started }),
            )
            .await
        }
        _ => Err(wire::RpcError {
            code: wire::ErrorCode::InvalidRequest,
            message: "not a keepers method".into(),
        }),
    }
}

async fn blocking(
    job: impl FnOnce() -> Result<serde_json::Value, wire::RpcError> + Send + 'static,
) -> Result<serde_json::Value, wire::RpcError> {
    match tokio::task::spawn_blocking(job).await {
        Ok(result) => result,
        Err(error) => Err(wire::RpcError {
            code: wire::ErrorCode::Internal,
            message: error.to_string(),
        }),
    }
}

/// Ask the actor for an acknowledgement, mapping a refusal to `InvalidRequest`.
async fn ack(
    handle: &DaemonHandle,
    command: impl FnOnce(oneshot::Sender<Result<(), String>>) -> KeeperCommand,
) -> Result<serde_json::Value, wire::RpcError> {
    ask(
        handle,
        wire::ErrorCode::InvalidRequest,
        command,
        |()| json!({ "ok": true }),
    )
    .await
}

/// Ask the actor and turn its answer into a JSON reply, mapping a refusal to
/// `code`.
async fn ask<T>(
    handle: &DaemonHandle,
    code: wire::ErrorCode,
    command: impl FnOnce(oneshot::Sender<Result<T, String>>) -> KeeperCommand,
    to_json: impl FnOnce(T) -> serde_json::Value,
) -> Result<serde_json::Value, wire::RpcError> {
    let (tx, rx) = oneshot::channel();
    handle.send(Command::Keepers(command(tx))).await;
    rx.await
        .unwrap_or_else(|_| Err("daemon dropped the reply".into()))
        .map(to_json)
        .map_err(|message| wire::RpcError { code, message })
}
