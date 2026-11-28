//! `~/.warpforge/daemon.json`: written by a daemon once it is listening.

use warpforge_protocol::DaemonEndpoint;

use super::DaemonProcess;

pub(super) fn read_endpoint() -> Option<DaemonEndpoint> {
    let path = dirs::home_dir()?.join(".warpforge").join("daemon.json");
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// Give a managed daemon time to finish its bounded login-shell capture.
#[tauri::command]
pub(crate) async fn daemon_endpoint(
    daemon: tauri::State<'_, DaemonProcess>,
) -> Result<DaemonEndpoint, String> {
    if let Some(reason) = &daemon.unusable {
        return Err(reason.clone());
    }
    let pid = daemon.pid();
    tauri::async_runtime::spawn_blocking(move || wait_for_endpoint(pid))
        .await
        .map_err(|error| format!("could not wait for daemon: {error}"))?
}

fn wait_for_endpoint(pid: Option<u32>) -> Result<DaemonEndpoint, String> {
    let path = dirs::home_dir()
        .ok_or_else(|| "cannot determine home directory".to_string())?
        .join(".warpforge")
        .join("daemon.json");

    let timeout = if pid.is_some() { 35 } else { 5 };
    for _ in 0..timeout * 10 {
        if let Ok(text) = std::fs::read_to_string(&path) {
            let endpoint: DaemonEndpoint =
                serde_json::from_str(&text).map_err(|e| format!("invalid daemon.json: {e}"))?;
            if pid.is_some_and(|pid| endpoint.pid != pid) {
                std::thread::sleep(std::time::Duration::from_millis(100));
                continue;
            }
            if endpoint.protocol_version != warpforge_protocol::PROTOCOL_VERSION {
                return Err(format!(
                    "incompatible daemon protocol {} (desktop requires {}); stop the running daemon and relaunch Warpforge",
                    endpoint.protocol_version,
                    warpforge_protocol::PROTOCOL_VERSION
                ));
            }
            if endpoint.version != env!("CARGO_PKG_VERSION") {
                return Err(format!(
                    "daemon version {} does not match desktop version {}; stop the running daemon and relaunch Warpforge",
                    endpoint.version,
                    env!("CARGO_PKG_VERSION")
                ));
            }
            return Ok(endpoint);
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }

    Err(format!(
        "daemon not ready at {} after {timeout} s",
        path.display()
    ))
}
