//! Side-channel ACP probe: spawn an agent process, run `initialize` →
//! `session/new`, read the `configOptions` (model/mode selectors) the agent
//! advertises up front, then immediately `session/cancel` and kill the child.
//!
//! The result is cached per-agent in SQLite so the New Task view can show a
//! model picker before any prompt is sent, without paying the probe cost on
//! every task creation. The probe never sends a prompt, so it costs nothing on
//! the agent side (no usage, no token spend) — only the cold-start of spawning
//! the CLI once per agent on enable / daemon startup.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
// `AsyncReadExt` is not used — tokio BufReader gives us a lines() method via
// `AsyncBufReadExt`, which we already import above. Keeping this file lean.
use tokio::process::Command;
use warpforge_protocol as wire;

use super::acp::{acp_error_detail, parse_config_options};

const PROBE_TIMEOUT: Duration = Duration::from_secs(15);

/// Spawn the agent's ACP command, do the initialize + session/new handshake
/// (no prompt), read `result.configOptions`, then cancel and kill.
///
/// `cwd` is a project path (representative when cache is global per agent) and
/// `extra_env`/`remove_env` mirror the account env a real session would use.
pub async fn probe_models(
    acp_command: &str,
    cwd: &Path,
    extra_env: &std::collections::HashMap<String, String>,
    remove_env: &[String],
) -> Result<Vec<wire::ConfigOption>> {
    let (result, missing) = probe_models_once(acp_command, cwd, extra_env, remove_env).await;
    let inherits_path =
        !extra_env.contains_key("PATH") && !remove_env.iter().any(|key| key == "PATH");
    if missing && inherits_path {
        let _ = crate::runtime_path::refresh().await;
        return probe_models_once(acp_command, cwd, extra_env, remove_env)
            .await
            .0;
    }
    result
}

async fn probe_models_once(
    acp_command: &str,
    cwd: &Path,
    extra_env: &std::collections::HashMap<String, String>,
    remove_env: &[String],
) -> (Result<Vec<wire::ConfigOption>>, bool) {
    let mut cmd = Command::new("sh");
    crate::runtime_path::apply(&mut cmd);
    cmd.args(["-c", acp_command])
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    for k in remove_env {
        cmd.env_remove(k);
    }
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => {
            let missing = error.kind() == std::io::ErrorKind::NotFound;
            let result =
                Err(error).with_context(|| format!("spawning agent probe `{acp_command}`"));
            return (result, missing);
        }
    };
    let pgid = child.id();
    let mut stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let _stderr = child.stderr.take();
    let mut reader = BufReader::new(stdout).lines();

    let result = tokio::time::timeout(PROBE_TIMEOUT, async {
        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": { "fs": { "readTextFile": true, "writeTextFile": true } }
            }
        });
        write_line(&mut stdin, &init_req).await?;
        let init_resp = read_response(&mut reader, 1).await?;
        if init_resp.get("error").is_some() {
            return Err(anyhow!(
                "agent rejected initialize: {}",
                acp_error_detail(&init_resp)
            ));
        }

        let new_req = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "session/new",
            "params": {
                "cwd": cwd.to_string_lossy(),
                "mcpServers": []
            }
        });
        write_line(&mut stdin, &new_req).await?;
        let new_resp = read_response(&mut reader, 2).await?;
        if new_resp.get("error").is_some() {
            return Err(anyhow!(
                "agent rejected session/new: {}",
                acp_error_detail(&new_resp)
            ));
        }

        let opts = new_resp
            .get("result")
            .and_then(|r| r.get("configOptions"))
            .map(|v| parse_config_options(Some(v)))
            .unwrap_or_default();

        // Best-effort cancel; ignore failure — we kill the process below.
        let cancel = json!({
            "jsonrpc": "2.0",
            "method": "session/cancel",
            "params": {}
        });
        let _ = write_line(&mut stdin, &cancel).await;
        Ok(opts)
    })
    .await;

    let exited = child.try_wait().ok().flatten();
    // Always clean up the process group regardless of outcome.
    #[cfg(unix)]
    if let Some(pgid) = pgid {
        crate::signal::signal_group(pgid, libc::SIGKILL);
    }
    let _ = child.start_kill();
    let status = child.wait().await.ok().or(exited);
    let missing = status.and_then(|status| status.code()) == Some(127);
    let result = result
        .map_err(|_| anyhow!("ACP probe timed out after {}s", PROBE_TIMEOUT.as_secs()))
        .and_then(|result| result);
    (result, missing)
}

/// Write one ndjson frame plus a trailing newline.
async fn write_line(stdin: &mut tokio::process::ChildStdin, value: &Value) -> Result<()> {
    let s = serde_json::to_string(value)?;
    stdin.write_all(s.as_bytes()).await?;
    stdin.write_all(b"\n").await?;
    stdin.flush().await?;
    Ok(())
}

/// Read frames until we find the JSON-RPC response with the expected id.
/// Intermediate notifications (method present, no id) are ignored.
async fn read_response(
    reader: &mut tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    expected_id: u64,
) -> Result<Value> {
    loop {
        match reader.next_line().await {
            Ok(Some(line)) => {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let value: Value = match serde_json::from_str(line) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                // Skip notifications (no id, has method).
                if value.get("method").is_some() && value.get("id").is_none() {
                    continue;
                }
                if value
                    .get("id")
                    .and_then(Value::as_u64)
                    .is_some_and(|id| id == expected_id)
                {
                    return Ok(value);
                }
            }
            Ok(None) => {
                return Err(anyhow!(
                    "agent closed stdout before replying to id {expected_id}"
                ))
            }
            Err(e) => return Err(anyhow!("reading agent probe stdout: {e}")),
        }
    }
}
