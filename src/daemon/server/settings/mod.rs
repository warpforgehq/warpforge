use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Context;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;
use warpforge_protocol as wire;

use super::AbortOnDrop;

mod schema;
use schema::Desktop;

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct SettingsFile {
    desktop: Desktop,
    local_storage_migrated: bool,
}

pub(super) struct Settings {
    path: PathBuf,
    last_seen: Mutex<Desktop>,
    changed: watch::Sender<()>,
}

impl Settings {
    pub(super) fn new(dir: PathBuf) -> Self {
        Self {
            path: dir.join("settings.json"),
            last_seen: Mutex::default(),
            changed: watch::channel(()).0,
        }
    }

    pub(super) async fn get(self: &Arc<Self>) -> Result<Value, wire::RpcError> {
        self.access(None).await
    }

    pub(super) async fn patch(
        self: &Arc<Self>,
        input: Value,
        migrate: bool,
    ) -> Result<Value, wire::RpcError> {
        let patch = serde_json::from_value::<Desktop>(input).map_err(|err| wire::RpcError {
            code: wire::ErrorCode::InvalidRequest,
            message: format!("invalid desktop settings patch: {err}"),
        })?;
        self.access(Some((patch.sanitized(), migrate))).await
    }

    async fn access(
        self: &Arc<Self>,
        patch: Option<(Desktop, bool)>,
    ) -> Result<Value, wire::RpcError> {
        let settings = Arc::clone(self);
        tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
            // Serialize read/modify/write and publication across all connections.
            let mut last = settings.last_seen.lock().expect("settings lock poisoned");
            let mut file = load(&settings.path)?;
            if let Some((patch, migrate)) = patch {
                if !migrate || !file.local_storage_migrated {
                    let before = file.desktop.clone();
                    file.desktop.apply(patch, migrate);
                    file.local_storage_migrated |= migrate;
                    if migrate || file.desktop != before {
                        save(&settings.path, &file)?;
                    }
                }
            }
            if *last != file.desktop {
                *last = file.desktop.clone();
                settings.changed.send_replace(());
            }
            Ok(serde_json::to_value(file.desktop)?)
        })
        .await
        .map_err(internal)?
        .map_err(internal)
    }

    // Re-read edits made by hand or by sync software while clients are listening.
    pub(super) fn poll(self: &Arc<Self>) -> AbortOnDrop {
        let settings = Arc::clone(self);
        AbortOnDrop(tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(2));
            loop {
                tick.tick().await;
                if settings.changed.receiver_count() != 0 {
                    // An editor can briefly leave invalid JSON. Keep the last good
                    // view and let explicit reads/patches surface the error.
                    let _ = settings.get().await;
                }
            }
        }))
    }

    pub(super) fn subscribe(&self, out: mpsc::Sender<Message>) -> AbortOnDrop {
        let mut receiver = self.changed.subscribe();
        AbortOnDrop(tokio::spawn(async move {
            let event = wire::ServerMessage::Event(wire::Event::SettingsChanged {});
            let text = serde_json::to_string(&event).expect("settings event serializes");
            while receiver.changed().await.is_ok() {
                if out.send(Message::Text(text.clone())).await.is_err() {
                    break;
                }
            }
        }))
    }
}

fn internal(error: impl std::fmt::Display) -> wire::RpcError {
    wire::RpcError {
        code: wire::ErrorCode::Internal,
        message: format!("desktop settings: {error}"),
    }
}

fn load(path: &Path) -> anyhow::Result<SettingsFile> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(SettingsFile::default()),
        Err(err) => return Err(err).with_context(|| format!("reading {}", path.display())),
    };
    let mut file: SettingsFile =
        serde_json::from_slice(&bytes).with_context(|| format!("parsing {}", path.display()))?;
    file.desktop = file.desktop.sanitized();
    Ok(file)
}

fn save(path: &Path, file: &SettingsFile) -> anyhow::Result<()> {
    let dir = path.parent().expect("settings path has a parent");
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(&mut tmp, file)?;
    tmp.write_all(b"\n")?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests;
