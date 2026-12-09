//! `~/.warpforge/config.yaml`: the one reader and writer every section uses.

use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::Result;
use serde::de::DeserializeOwned;
use serde_yaml::{Mapping, Value};

/// @returns the path of the global config file.
pub fn config_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".warpforge")
        .join("config.yaml")
}

/// Parse the file as `T`.
///
/// @param path the config file.
/// @returns the parsed value; `T::default()` when missing or unparsable.
pub fn load<T: DeserializeOwned + Default>(path: &Path) -> T {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_yaml::from_str(&raw).ok())
        .unwrap_or_default()
}

/// Apply `edit` to the root mapping and write the file atomically, keeping
/// every key `edit` leaves alone. A missing or empty file starts empty; a file
/// that does not parse is an error, so a typo never wipes the other keys.
///
/// @param path the config file.
/// @param edit changes the root mapping in place.
pub fn update(path: &Path, edit: impl FnOnce(&mut Mapping) -> Result<()>) -> Result<()> {
    let mut root: Value = match std::fs::read_to_string(path) {
        Ok(raw) => serde_yaml::from_str(&raw)
            .map_err(|e| anyhow::anyhow!("config.yaml does not parse: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Value::Null,
        Err(e) => return Err(e.into()),
    };
    if root.is_null() {
        root = Value::Mapping(Mapping::new());
    }
    let root_map = root
        .as_mapping_mut()
        .ok_or_else(|| anyhow::anyhow!("config.yaml is not a mapping"))?;
    edit(root_map)?;
    // A symlinked config.yaml is rewritten at its target; renaming onto the
    // link itself would replace it with a plain file.
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let dir = target.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(serde_yaml::to_string(&root)?.as_bytes())?;
    tmp.persist(&target)?;
    Ok(())
}

/// The nested mapping under `key`, created when missing.
///
/// @param root the root mapping.
/// @param key the section name, e.g. `history`.
/// @returns the section; an error when `key` holds a non-mapping value.
pub fn section<'a>(root: &'a mut Mapping, key: &str) -> Result<&'a mut Mapping> {
    if !root.contains_key(key) {
        root.insert(Value::String(key.into()), Value::Mapping(Mapping::new()));
    }
    root.get_mut(key)
        .and_then(Value::as_mapping_mut)
        .ok_or_else(|| anyhow::anyhow!("config.yaml '{key}' is not a mapping"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_keeps_other_keys() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.yaml");
        std::fs::write(&path, "history:\n  retention_days: 15\nother: 1\n").unwrap();

        update(&path, |root| {
            root.insert("keep_awake".into(), true.into());
            let history = section(root, "history")?;
            history.insert("delete_closed_after_days".into(), Value::Number(7.into()));
            Ok(())
        })
        .unwrap();

        let raw = std::fs::read_to_string(&path).unwrap();
        for expected in [
            "retention_days: 15",
            "delete_closed_after_days: 7",
            "other: 1",
            "keep_awake: true",
        ] {
            assert!(raw.contains(expected), "{expected} missing from {raw}");
        }
    }

    #[test]
    fn update_starts_from_an_empty_or_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("config.yaml");
        update(&path, |root| {
            section(root, "memory")?.insert("embedding".into(), "none".into());
            Ok(())
        })
        .unwrap();
        std::fs::write(&path, "").unwrap();
        update(&path, |root| {
            root.insert("keep_awake".into(), false.into());
            Ok(())
        })
        .unwrap();
        let root: Value = load(&path);
        assert_eq!(root.get("keep_awake"), Some(&Value::Bool(false)));
    }

    #[test]
    fn an_unparsable_file_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.yaml");
        std::fs::write(&path, "history: [\n").unwrap();
        assert!(update(&path, |root| {
            root.insert("keep_awake".into(), true.into());
            Ok(())
        })
        .is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "history: [\n");
    }

    #[test]
    fn a_non_mapping_section_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.yaml");
        std::fs::write(&path, "history: 3\n").unwrap();
        assert!(update(&path, |root| section(root, "history").map(|_| ())).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "history: 3\n");
    }
}
