//! What a project's worktrees get without being told: the dependency and build
//! folders seeded when `worktree.seed` is absent, and the git-ignored `.env`
//! files the project config page offers to add to `worktree.copy`.

use std::path::Path;
use std::process::Command;

use crate::worktree_config::validate_seed;

/// Folder names seeded by default. Each holds only installed dependencies or
/// build output that a worktree would otherwise rebuild. Python virtualenvs
/// are left out: they hard-code the root's absolute path, so a clone would
/// still run and install into the root's environment.
pub(crate) const AUTO_SEED_DIRS: &[&str] = &["node_modules", "target", "Pods", ".gradle", ".turbo"];

/// Deepest folder considered, in path segments (`desktop/src-tauri/target`).
const MAX_SEED_DEPTH: usize = 4;

/// What detection found in a project root.
#[derive(Debug, Default, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detected {
    /// Folders seeded while `worktree.seed` is absent.
    pub seed: Vec<String>,
    /// Git-ignored `.env`-style files at the root.
    pub env_files: Vec<String>,
}

/// Detect the default seed folders and the ignored `.env` files of a project.
///
/// @param root The project root.
/// @returns Both lists; empty when git is unavailable or the root is not a repo.
pub fn detect(root: &Path) -> Detected {
    let entries = ignored_entries(root);
    Detected {
        seed: seed_dirs_in(&entries),
        env_files: env_files_in(&entries),
    }
}

/// The folders seeded when `worktree.seed` is absent.
///
/// @param root The project root.
/// @returns Paths relative to `root`, without a trailing slash.
pub(super) fn default_seed(root: &Path) -> Vec<String> {
    seed_dirs_in(&ignored_entries(root))
}

/// Ignored paths under the root, relative to it. With `--directory` git lists a
/// wholly ignored folder once and does not descend into it.
fn ignored_entries(root: &Path) -> Vec<String> {
    let output = Command::new("git")
        .args([
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
        ])
        .current_dir(root)
        .stdin(std::process::Stdio::null())
        .output();
    match output {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout)
            .split('\0')
            .filter(|entry| !entry.is_empty())
            .map(str::to_owned)
            .collect(),
        _ => Vec::new(),
    }
}

pub(super) fn seed_dirs_in(entries: &[String]) -> Vec<String> {
    entries
        .iter()
        .filter_map(|entry| entry.strip_suffix('/'))
        .filter(|dir| {
            let parts: Vec<&str> = dir.split('/').collect();
            parts.len() <= MAX_SEED_DEPTH
                && parts
                    .last()
                    .is_some_and(|name| AUTO_SEED_DIRS.contains(name))
                && validate_seed(dir).is_ok()
        })
        .map(str::to_owned)
        .collect()
}

pub(super) fn env_files_in(entries: &[String]) -> Vec<String> {
    entries
        .iter()
        .filter(|name| !name.contains('/') && !name.contains(['*', '?', '[', ']', '{', '}']))
        .filter(|name| *name == ".env" || name.starts_with(".env."))
        .cloned()
        .collect()
}
