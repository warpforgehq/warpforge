//! The `keep_awake:` key of `~/.warpforge/config.yaml`. Off when missing.

use std::path::{Path, PathBuf};

use anyhow::Result;
use serde_yaml::{Mapping, Value};

const KEY: &str = "keep_awake";

/// @returns the persisted setting; false when unset or unreadable.
pub fn load() -> bool {
    load_from(&config_path())
}

/// Persist the setting, preserving every other key in the file.
///
/// @param enabled the new value.
pub fn save(enabled: bool) -> Result<()> {
    save_to(&config_path(), enabled)
}

pub(super) fn load_from(path: &Path) -> bool {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_yaml::from_str::<Value>(&raw).ok())
        .and_then(|root| root.get(KEY).and_then(Value::as_bool))
        .unwrap_or(false)
}

pub(super) fn save_to(path: &Path, enabled: bool) -> Result<()> {
    let mut root: Value = match std::fs::read_to_string(path) {
        Ok(raw) => serde_yaml::from_str(&raw).unwrap_or_else(|_| Value::Mapping(Mapping::new())),
        Err(_) => Value::Mapping(Mapping::new()),
    };
    if root.is_null() {
        root = Value::Mapping(Mapping::new());
    }
    let root_map = root
        .as_mapping_mut()
        .ok_or_else(|| anyhow::anyhow!("config.yaml is not a mapping"))?;
    root_map.insert(Value::String(KEY.into()), Value::Bool(enabled));
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_yaml::to_string(&root)?)?;
    Ok(())
}

fn config_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".warpforge")
        .join("config.yaml")
}
