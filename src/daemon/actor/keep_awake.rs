use std::time::Instant;

use tokio::sync::oneshot;
use warpforge_protocol as wire;

use crate::daemon::actor::{Command, Daemon, DaemonHandle};
use crate::daemon::keep_awake;

impl Daemon {
    pub(super) fn sync_keep_awake(&mut self) {
        let needed = self.keep_awake.enabled()
            && keep_awake::needs_awake(self.tasks.values().map(|task| &task.status));
        self.keep_awake.sync(needed, Instant::now());
    }

    pub(super) fn keep_awake_settings(&self) -> wire::KeepAwakeSettings {
        wire::KeepAwakeSettings {
            enabled: self.keep_awake.enabled(),
        }
    }

    pub(super) fn set_keep_awake(
        &mut self,
        enabled: bool,
    ) -> Result<wire::KeepAwakeSettings, String> {
        keep_awake::config::save(enabled).map_err(|e| format!("{e:#}"))?;
        self.keep_awake.set_enabled(enabled);
        self.sync_keep_awake();
        Ok(self.keep_awake_settings())
    }
}

impl DaemonHandle {
    pub async fn keep_awake_settings(&self) -> wire::KeepAwakeSettings {
        let (tx, rx) = oneshot::channel();
        self.send(Command::KeepAwakeGetSettings { reply: tx }).await;
        rx.await.unwrap_or_default()
    }

    /// @param enabled whether to keep the Mac awake while agents work.
    /// @returns the setting as now applied.
    pub async fn set_keep_awake(&self, enabled: bool) -> Result<wire::KeepAwakeSettings, String> {
        let (tx, rx) = oneshot::channel();
        self.send(Command::KeepAwakeSetSettings { enabled, reply: tx })
            .await;
        rx.await
            .unwrap_or_else(|_| Err("daemon dropped the keep-awake settings request".into()))
    }
}
