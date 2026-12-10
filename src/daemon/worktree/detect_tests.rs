use std::io;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use super::detect::{detect, env_files_in, seed_dirs_in, setup_for, Detected};
use super::setup::apply;
use crate::worktree_config::WorktreeConfig;

fn entries(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn write(root: &Path, rel: &str) {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, "x").unwrap();
}

fn git_repo(gitignore: &str) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    let ok = Command::new("git")
        .args(["init", "-q"])
        .current_dir(root.path())
        .status()
        .unwrap()
        .success();
    assert!(ok);
    std::fs::write(root.path().join(".gitignore"), gitignore).unwrap();
    root
}

fn fake_clone(_src: &Path, dst: &Path) -> io::Result<()> {
    std::fs::create_dir(dst)
}

#[test]
fn seeds_only_ignored_cache_folders_within_the_depth_limit() {
    let found = seed_dirs_in(&entries(&[
        "node_modules/",
        "desktop/src-tauri/target/",
        "a/b/c/d/node_modules/",
        "dist/",
        ".venv/",
        "target",
        ".warpforge/worktrees/t_1/node_modules/",
        ".DS_Store",
    ]));
    assert_eq!(found, vec!["node_modules", "desktop/src-tauri/target"]);
}

#[test]
fn offers_root_env_files_only() {
    let found = env_files_in(&entries(&[
        ".env",
        ".env.local",
        ".envrc",
        "api/.env",
        ".env.d/",
        ".env[1]",
    ]));
    assert_eq!(found, vec![".env", ".env.local"]);
}

#[test]
fn detects_from_a_real_repository() {
    let root = git_repo("node_modules/\ntarget/\n.env*\ndist/\n");
    write(root.path(), "node_modules/pkg/index.js");
    write(root.path(), "web/node_modules/pkg/index.js");
    write(root.path(), "target/debug/app");
    write(root.path(), "dist/app.js");
    write(root.path(), ".env");
    write(root.path(), ".env.local");
    let mut found = detect(root.path());
    found.seed.sort();
    found.env_files.sort();
    assert_eq!(
        found,
        Detected {
            seed: entries(&["node_modules", "target", "web/node_modules"]),
            env_files: entries(&[".env", ".env.local"]),
            setup: None,
        }
    );
}

#[test]
fn suggests_the_install_for_each_lockfile() {
    let cases = [
        ("bun.lock", "bun install --frozen-lockfile"),
        ("bun.lockb", "bun install --frozen-lockfile"),
        ("pnpm-lock.yaml", "pnpm install --frozen-lockfile"),
        ("package-lock.json", "npm ci"),
        ("yarn.lock", "yarn install --immutable"),
    ];
    for (lock, install) in cases {
        let root = tempfile::tempdir().unwrap();
        write(root.path(), lock);
        let seed = entries(&["node_modules"]);
        assert_eq!(
            setup_for(root.path(), &seed).as_deref(),
            Some(install),
            "{lock}"
        );
    }
}

#[test]
fn subfolders_change_directory_without_leaking_into_the_next_step() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "package-lock.json");
    write(root.path(), "desktop/bun.lock");
    write(root.path(), "web/yarn.lock");
    let seed = entries(&["web/node_modules", "node_modules", "desktop/node_modules"]);
    assert_eq!(
        setup_for(root.path(), &seed).as_deref(),
        Some(
            "npm ci && (cd desktop && bun install --frozen-lockfile) \
             && cd web && yarn install --immutable"
        )
    );
}

#[test]
fn no_suggestion_without_a_lockfile_beside_node_modules() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "Cargo.lock");
    write(root.path(), "packages/a/package.json");
    let seed = entries(&["target", "node_modules", "packages/a/node_modules"]);
    assert_eq!(setup_for(root.path(), &seed), None);
}

#[test]
fn detection_reads_the_lockfile_next_to_a_seeded_folder() {
    let root = git_repo("node_modules/\n");
    write(root.path(), "desktop/node_modules/pkg/index.js");
    write(root.path(), "desktop/bun.lockb");
    assert_eq!(
        detect(root.path()).setup.as_deref(),
        Some("cd desktop && bun install --frozen-lockfile")
    );
}

#[test]
fn outside_a_repository_nothing_is_detected() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "node_modules/pkg/index.js");
    assert_eq!(detect(root.path()), Detected::default());
}

async fn apply_seed(seed: Option<Vec<String>>) -> tempfile::TempDir {
    let root = git_repo("node_modules/\n");
    std::fs::create_dir_all(root.path().join(".warpforge/worktrees")).unwrap();
    write(root.path(), "node_modules/pkg/index.js");
    let wt = tempfile::tempdir().unwrap();
    let config = WorktreeConfig {
        copy: Vec::new(),
        seed,
        setup: None,
    };
    let timeout = Duration::from_secs(10);
    let out = apply(root.path(), wt.path(), "t_1", &config, fake_clone, timeout).await;
    assert_eq!(out, None);
    wt
}

#[tokio::test]
async fn an_absent_seed_clones_the_detected_folders() {
    let wt = apply_seed(None).await;
    assert!(wt.path().join("node_modules").is_dir());
}

#[tokio::test]
async fn an_empty_seed_clones_nothing() {
    let wt = apply_seed(Some(Vec::new())).await;
    assert!(!wt.path().join("node_modules").exists());
}
