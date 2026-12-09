//! Keeps the Mac out of idle sleep while agents work (ADR 0038, decision 7).
//!
//! The actor calls [`KeepAwake::sync`] on every config poll tick with whether
//! the machine needs to stay awake right now; this type owns the single
//! `caffeinate` process and the release debounce.

use std::time::{Duration, Instant};

use crate::daemon::task::TaskStatus;

mod caffeinate;
pub mod config;

#[cfg(test)]
mod tests;

/// How long the hold outlives the last running turn, so back-to-back turns
/// reuse one process instead of respawning it.
pub(crate) const RELEASE_DELAY: Duration = Duration::from_secs(60);

/// A live hold on the system. Dropping it releases the hold.
pub(crate) type Hold = Box<dyn Send + Sync>;

/// Starts a hold; `None` when it cannot (no `caffeinate`, not macOS).
pub(crate) type Spawner = Box<dyn FnMut() -> Option<Hold> + Send + Sync>;

pub(crate) struct KeepAwake {
    enabled: bool,
    /// Set from the first wanted sync until release, even when the spawn
    /// failed, so a failing spawner is not retried on every sync.
    held: bool,
    hold: Option<Hold>,
    release_at: Option<Instant>,
    spawn: Spawner,
}

impl KeepAwake {
    /// The production instance: `caffeinate -i -w <daemon pid>` on macOS.
    ///
    /// @param enabled the persisted setting.
    /// @returns a keeper that holds nothing until the first `sync`.
    pub(crate) fn new(enabled: bool) -> Self {
        Self::with_spawner(enabled, Box::new(caffeinate::spawn))
    }

    /// @param enabled the persisted setting.
    /// @param spawn starts one hold.
    /// @returns a keeper that holds nothing until the first `sync`.
    pub(crate) fn with_spawner(enabled: bool, spawn: Spawner) -> Self {
        Self {
            enabled,
            held: false,
            hold: None,
            release_at: None,
            spawn,
        }
    }

    pub(crate) fn enabled(&self) -> bool {
        self.enabled
    }

    pub(crate) fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
        if !enabled {
            self.release();
        }
    }

    /// Bring the hold in line with demand. Disabled releases at once; no
    /// demand releases only after [`RELEASE_DELAY`] without demand.
    ///
    /// @param needed whether anything needs the Mac awake right now.
    /// @param now the current time.
    pub(crate) fn sync(&mut self, needed: bool, now: Instant) {
        if !self.enabled {
            self.release();
            return;
        }
        if needed {
            self.release_at = None;
            if !self.held {
                self.held = true;
                self.hold = (self.spawn)();
            }
            return;
        }
        if !self.held {
            return;
        }
        match self.release_at {
            None => self.release_at = Some(now + RELEASE_DELAY),
            Some(at) if now >= at => self.release(),
            Some(_) => {}
        }
    }

    pub(crate) fn release(&mut self) {
        self.held = false;
        self.hold = None;
        self.release_at = None;
    }
}

/// The one place that decides whether the Mac must stay awake.
///
/// @param statuses the status of every task the daemon knows.
/// @returns true while any agent session is running a turn.
pub(crate) fn needs_awake<'a>(statuses: impl IntoIterator<Item = &'a TaskStatus>) -> bool {
    statuses
        .into_iter()
        .any(|status| *status == TaskStatus::Running)
}
