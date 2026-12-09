//! One keeper file as the UI edits it: raw text in, raw text out, written by
//! the daemon alone (ADR 0030 on the ADR 0035 writer).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::Serialize;
use warpforge_protocol as wire;

use super::{keepers_dir, parse_keeper};
use crate::config::{read_config_text, resolve_config_path};
use crate::daemon::actor::project_config::fingerprint;

/// The `keepers.read` reply.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeeperFile {
    pub id: String,
    /// Relative to the project root.
    pub path: String,
    /// Empty when no file has this id.
    pub text: String,
    pub fingerprint: Option<String>,
}

/// Read one keeper file.
/// @param root the project's root
/// @param id the keeper id, the file stem
/// @returns its text and fingerprint, or an empty text and no fingerprint when absent
pub fn read_keeper_file(root: &Path, id: &str) -> Result<KeeperFile, wire::RpcError> {
    let path = locate(root, id)?;
    let text = read_config_text(root, &path).map_err(internal)?;
    Ok(KeeperFile {
        id: id.to_string(),
        path: relative(root, &path),
        fingerprint: text.as_deref().map(|text| fingerprint(&path, text)),
        text: text.unwrap_or_default(),
    })
}

/// Write one keeper file: refused when the file is not at `base`, when the
/// text does not parse as a keeper, or, for `base: None`, when it exists.
/// @param root the project's root
/// @param request the id, the whole new text and the base fingerprint
/// @returns the fingerprint of the written file
pub fn save_keeper_file(root: &Path, request: &wire::KeeperSave) -> Result<String, wire::RpcError> {
    let path = locate(root, &request.keeper_id)?;
    let current = || -> Result<Option<String>, wire::RpcError> {
        let text = read_config_text(root, &path).map_err(internal)?;
        Ok(text.map(|text| fingerprint(&path, &text)))
    };
    let base = current()?;
    if request.base != base {
        return Err(changed(base));
    }
    if let Err(message) = parse_keeper(&request.keeper_id, &request.text).0 {
        return Err(wire::RpcError {
            code: wire::ErrorCode::ConfigInvalid {
                line: None,
                column: None,
            },
            message,
        });
    }
    let target = resolve_config_path(root, &path).map_err(internal)?;
    let parent = target.parent().ok_or_else(|| internal("no parent"))?;
    fs::create_dir_all(parent).map_err(internal)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(internal)?;
    temp.write_all(request.text.as_bytes()).map_err(internal)?;
    if base.is_some() {
        let permissions = fs::metadata(&target).map_err(internal)?.permissions();
        temp.as_file()
            .set_permissions(permissions)
            .map_err(internal)?;
    }
    let now = current()?;
    if now != base {
        return Err(changed(now));
    }
    if base.is_some() {
        temp.persist(&target).map_err(internal)?;
    } else if let Err(error) = temp.persist_noclobber(&target) {
        if error.error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(internal(error));
        }
        return Err(changed(current()?));
    }
    Ok(fingerprint(&path, &request.text))
}

/// The existing `.yaml` or `.yml` file for `id`, else where a new one goes.
fn locate(root: &Path, id: &str) -> Result<PathBuf, wire::RpcError> {
    let valid = !id.is_empty() && !id.starts_with('.') && id.chars().all(id_char);
    if !valid {
        return Err(wire::RpcError {
            code: wire::ErrorCode::InvalidRequest,
            message: format!("invalid keeper id {id:?}: use letters, digits, `-` and `_`"),
        });
    }
    let dir = keepers_dir(root);
    let yaml = dir.join(format!("{id}.yaml"));
    let yml = dir.join(format!("{id}.yml"));
    if yaml.symlink_metadata().is_err() && yml.symlink_metadata().is_ok() {
        return Ok(yml);
    }
    Ok(yaml)
}

fn id_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .display()
        .to_string()
}

fn changed(fingerprint: Option<String>) -> wire::RpcError {
    wire::RpcError {
        code: wire::ErrorCode::ConfigChanged { fingerprint },
        message: "The keeper file changed on disk".into(),
    }
}

fn internal(error: impl std::fmt::Display) -> wire::RpcError {
    wire::RpcError {
        code: wire::ErrorCode::Internal,
        message: error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn save(
        root: &Path,
        id: &str,
        text: &str,
        base: Option<String>,
    ) -> Result<String, wire::RpcError> {
        let request = wire::KeeperSave {
            project: "demo".into(),
            keeper_id: id.into(),
            text: text.into(),
            base,
        };
        save_keeper_file(root, &request)
    }

    fn changed_on_disk(error: wire::RpcError) -> bool {
        matches!(error.code, wire::ErrorCode::ConfigChanged { .. })
    }

    #[test]
    fn a_save_keeps_comments_and_unknown_keys_and_moves_the_fingerprint() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        let first = "version: 1\n# team rule\npreset: review\nowner: ops # ours\n";
        let base = save(root, "review", first, None).unwrap();
        let read = read_keeper_file(root, "review").unwrap();
        assert_eq!(read.text, first);
        assert_eq!(read.fingerprint, Some(base.clone()));
        assert_eq!(read.path, ".warpforge/keepers/review.yaml");

        let edited = format!("{first}min_severity: high\n");
        let next = save(root, "review", &edited, Some(base.clone())).unwrap();
        assert_ne!(next, base);
        assert_eq!(read_keeper_file(root, "review").unwrap().text, edited);
    }

    #[test]
    fn a_stale_base_an_existing_file_and_an_invalid_keeper_are_refused() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        let first = "version: 1\npreset: review\n";
        let base = save(root, "review", first, None).unwrap();
        let other = "version: 1\npreset: slop\n";

        assert!(changed_on_disk(
            save(root, "review", other, None).unwrap_err()
        ));
        let stale = save(root, "review", other, Some("old".into())).unwrap_err();
        assert!(changed_on_disk(stale));

        let broken = "version: 1\nwhen: nightly\npreset: review\n";
        let invalid = save(root, "review", broken, Some(base)).unwrap_err();
        assert!(matches!(
            invalid.code,
            wire::ErrorCode::ConfigInvalid { .. }
        ));
        assert!(invalid.message.contains("when"), "{}", invalid.message);
        assert_eq!(read_keeper_file(root, "review").unwrap().text, first);
    }

    #[test]
    fn a_yml_file_is_edited_in_place_and_a_path_id_is_refused() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        let dir = keepers_dir(root);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("own.yml"), "name: Own\nprompt: Check.\n").unwrap();
        let read = read_keeper_file(root, "own").unwrap();
        assert_eq!(read.path, ".warpforge/keepers/own.yml");
        save(root, "own", "name: Own\nprompt: More.\n", read.fingerprint).unwrap();
        assert!(!dir.join("own.yaml").exists());

        for id in ["../x", "a/b", "", ".hidden"] {
            let error = save(root, id, "name: X\nprompt: Y.\n", None).unwrap_err();
            assert_eq!(error.code, wire::ErrorCode::InvalidRequest, "{id}");
        }
    }
}
