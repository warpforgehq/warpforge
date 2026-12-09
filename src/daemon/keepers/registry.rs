use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use warpforge_protocol as wire;

use super::{keepers_dir, parse_keeper_in};

/// The project's keeper files, `.yaml` and `.yml`, sorted by file name; on a
/// duplicate stem the first file wins. Built-in presets are not listed: one
/// runs only when a file here names it. The project config's `keepers.when`
/// applies to every file.
/// @param project_path the project's root
/// @returns one entry per keeper id
pub fn list_keepers(project_path: &Path) -> Vec<wire::KeeperEntry> {
    let mut files: Vec<PathBuf> = fs::read_dir(keepers_dir(project_path))
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    matches!(
                        path.extension().and_then(|e| e.to_str()),
                        Some("yaml") | Some("yml")
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    let ready_default = crate::config::load_workspace_config(project_path)
        .and_then(|config| config.keepers)
        .and_then(|keepers| keepers.when)
        .is_some();

    let mut out: Vec<wire::KeeperEntry> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for path in files {
        let Some(id) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if !seen.insert(id.clone()) {
            if let Some(existing) = out.iter_mut().find(|k| k.id == id) {
                existing
                    .warnings
                    .push(format!("duplicate keeper file ignored: {file_name}"));
            }
            continue;
        }
        let (definition, warnings) = match fs::read_to_string(&path) {
            Ok(text) => parse_keeper_in(&id, &text, ready_default),
            Err(e) => (Err(format!("reading {file_name}: {e}")), Vec::new()),
        };
        let (definition, error) = match definition {
            Ok(definition) => (Some(definition), None),
            Err(error) => (None, Some(error)),
        };
        out.push(wire::KeeperEntry {
            id,
            definition,
            error,
            warnings,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        dir
    }

    fn when(dir: &tempfile::TempDir, id: &str) -> wire::KeeperWhen {
        list_keepers(dir.path())
            .into_iter()
            .find(|entry| entry.id == id)
            .and_then(|entry| entry.definition)
            .unwrap()
            .when
    }

    const KEEPERS: &[(&str, &str)] = &[
        (
            ".warpforge/keepers/pinned.yaml",
            "preset: review\nwhen: commit\n",
        ),
        (".warpforge/keepers/review.yaml", "preset: review\n"),
        (".warpforge/keepers/security.yaml", "preset: security\n"),
        (".warpforge/keepers/own.yaml", "name: Own\nprompt: Check.\n"),
    ];

    #[test]
    fn the_project_setting_moves_commit_keepers_unless_their_file_pins_when() {
        let mut files = KEEPERS.to_vec();
        files.push((".warpforge/workspace.yaml", "keepers:\n  when: ready\n"));
        let dir = project(&files);
        assert_eq!(when(&dir, "pinned"), wire::KeeperWhen::Commit);
        assert_eq!(when(&dir, "review"), wire::KeeperWhen::Ready);
        assert_eq!(when(&dir, "security"), wire::KeeperWhen::Ready);
        assert_eq!(when(&dir, "own"), wire::KeeperWhen::Ready);
    }

    #[test]
    fn without_the_setting_presets_keep_their_when() {
        let dir = project(KEEPERS);
        assert_eq!(when(&dir, "review"), wire::KeeperWhen::Commit);
        assert_eq!(when(&dir, "security"), wire::KeeperWhen::Ready);
    }

    #[test]
    fn the_local_overlay_alone_sets_it() {
        let mut files = KEEPERS.to_vec();
        files.push((".warpforge/workspace.yaml", "services: {}\n"));
        files.push((
            ".warpforge/workspace.local.yaml",
            "keepers:\n  when: ready\n",
        ));
        let dir = project(&files);
        assert_eq!(when(&dir, "review"), wire::KeeperWhen::Ready);
        assert_eq!(when(&dir, "pinned"), wire::KeeperWhen::Commit);
    }

    #[test]
    fn a_value_other_than_ready_is_a_config_error() {
        let dir = project(&[(".warpforge/workspace.yaml", "keepers:\n  when: commit\n")]);
        let error = crate::config::try_load_workspace_config(dir.path()).unwrap_err();
        assert!(format!("{error:#}").contains("ready"), "{error:#}");
    }
}
