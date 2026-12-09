//! Server dispatcher topic: keep awake.

use crate::daemon::actor::DaemonHandle;
use crate::daemon::server::util::rpc_err;
use warpforge_protocol as wire;

pub(super) async fn keep_awake_get_settings(
    handle: &DaemonHandle,
) -> Result<serde_json::Value, wire::RpcError> {
    let settings = handle.keep_awake_settings().await;
    serde_json::to_value(settings).map_err(|e| rpc_err(e.to_string()))
}

pub(super) async fn keep_awake_set_settings(
    handle: &DaemonHandle,
    enabled: bool,
) -> Result<serde_json::Value, wire::RpcError> {
    let settings = handle.set_keep_awake(enabled).await.map_err(rpc_err)?;
    serde_json::to_value(settings).map_err(|e| rpc_err(e.to_string()))
}
