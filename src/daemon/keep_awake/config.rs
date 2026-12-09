//! The `keep_awake:` key of `~/.warpforge/config.yaml`. Off when missing.

use std::path::Path;

use anyhow::Result;
use serde_yaml::Value;

use crate::daemon::global_config;

const KEY: &str = "keep_awake";

/// @returns the persisted setting; false when unset or unreadable.
pub fn load() -> bool {
    load_from(&global_config::config_path())
}

/// Persist the setting, preserving every other key in the file.
///
/// @param enabled the new value.
pub fn save(enabled: bool) -> Result<()> {
    save_to(&global_config::config_path(), enabled)
}

pub(super) fn load_from(path: &Path) -> bool {
    global_config::load::<Value>(path)
        .get(KEY)
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub(super) fn save_to(path: &Path, enabled: bool) -> Result<()> {
    global_config::update(path, |root| {
        root.insert(Value::String(KEY.into()), Value::Bool(enabled));
        Ok(())
    })
}
