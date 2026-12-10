use std::io;
use std::path::Path;
use std::time::Duration;

use super::seed::seed_dirs;
use super::setup::apply;
use crate::worktree_config::WorktreeConfig;

fn write(root: &Path, rel: &str, body: &str) {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

fn dirs(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn fake_clone(_src: &Path, dst: &Path) -> io::Result<()> {
    std::fs::create_dir(dst)?;
    std::fs::write(dst.join("cloned"), "")
}

fn unsupported(_src: &Path, _dst: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

fn fails_midway(_src: &Path, dst: &Path) -> io::Result<()> {
    std::fs::create_dir(dst)?;
    Err(io::ErrorKind::PermissionDenied.into())
}

#[test]
fn seed_clones_configured_directories_at_their_relative_paths() {
    let (root, dest) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write(root.path(), "target/debug/app", "bin");
    write(root.path(), "desktop/node_modules/pkg/index.js", "x");
    let seeds = dirs(&["target", "desktop/node_modules/", "missing"]);
    let cloned = seed_dirs(root.path(), dest.path(), &seeds, fake_clone).unwrap();
    assert_eq!(cloned, 2);
    assert!(dest.path().join("target/cloned").exists());
    assert!(dest.path().join("desktop/node_modules/cloned").exists());
    assert!(!dest.path().join("missing").exists());
}

#[test]
fn seed_leaves_existing_targets_and_non_directories_alone() {
    let (root, dest) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write(root.path(), "target/debug/app", "bin");
    write(root.path(), "notes.txt", "file");
    write(dest.path(), "target/keep", "mine");
    let seeds = dirs(&["target", "notes.txt"]);
    let cloned = seed_dirs(root.path(), dest.path(), &seeds, fake_clone).unwrap();
    assert_eq!(cloned, 0);
    assert!(dest.path().join("target/keep").exists());
    assert!(!dest.path().join("target/cloned").exists());
    assert!(!dest.path().join("notes.txt").exists());
}

#[test]
fn seed_skips_when_the_filesystem_cannot_clone() {
    let (root, dest) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write(root.path(), "target/debug/app", "bin");
    write(root.path(), "node_modules/pkg/index.js", "x");
    let seeds = dirs(&["target", "node_modules"]);
    let cloned = seed_dirs(root.path(), dest.path(), &seeds, unsupported).unwrap();
    assert_eq!(cloned, 0);
    assert!(!dest.path().join("target").exists());
    assert!(!dest.path().join("node_modules").exists());
}

#[test]
fn a_failed_clone_is_an_error_and_leaves_no_partial_directory() {
    let (root, dest) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write(root.path(), "target/debug/app", "bin");
    let seeds = dirs(&["target"]);
    let err = seed_dirs(root.path(), dest.path(), &seeds, fails_midway).unwrap_err();
    assert!(format!("{err:#}").contains("seeding target"), "{err:#}");
    assert!(!dest.path().join("target").exists());
}

#[cfg(unix)]
#[test]
fn seed_refuses_a_directory_reached_through_a_symlink_out_of_the_root() {
    let (root, dest, outside) = (
        tempfile::tempdir().unwrap(),
        tempfile::tempdir().unwrap(),
        tempfile::tempdir().unwrap(),
    );
    write(outside.path(), "target/secret", "s");
    let (r, o) = (root.path(), outside.path());
    std::os::unix::fs::symlink(o, r.join("link")).unwrap();
    std::os::unix::fs::symlink(o.join("target"), r.join("target")).unwrap();
    assert!(seed_dirs(r, dest.path(), &dirs(&["link/target"]), fake_clone).is_err());
    let cloned = seed_dirs(r, dest.path(), &dirs(&["target"]), fake_clone).unwrap();
    assert_eq!(cloned, 0);
    assert!(!dest.path().join("link").join("target").exists());
}

#[cfg(target_os = "macos")]
#[test]
fn the_real_cloner_copies_a_tree_or_reports_unsupported() {
    let (root, dest) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write(root.path(), "target/debug/deep/app", "bin");
    let (src, dst) = (root.path().join("target"), dest.path().join("target"));
    match super::seed::clone_dir(&src, &dst) {
        Ok(()) => {
            let body = std::fs::read_to_string(dst.join("debug/deep/app")).unwrap();
            assert_eq!(body, "bin");
        }
        Err(e) => assert_eq!(e.kind(), io::ErrorKind::Unsupported, "{e}"),
    }
}

fn seed_then_setup(seed: &[&str]) -> WorktreeConfig {
    WorktreeConfig {
        copy: Vec::new(),
        seed: Some(dirs(seed)),
        setup: Some("touch ran".into()),
    }
}

#[tokio::test]
async fn a_failed_seed_is_reported_and_setup_does_not_run() {
    let (root, wt) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    std::fs::create_dir_all(root.path().join(".warpforge/worktrees")).unwrap();
    write(root.path(), "target/debug/app", "bin");
    let config = seed_then_setup(&["target"]);
    let timeout = Duration::from_secs(10);
    let out = apply(
        root.path(),
        wt.path(),
        "t_1",
        &config,
        fails_midway,
        timeout,
    )
    .await;
    let message = out.expect("failure is reported");
    assert!(message.contains("seeding"), "{message}");
    assert!(wt.path().exists());
    assert!(!wt.path().join("ran").exists());
}

#[tokio::test]
async fn an_unclonable_filesystem_still_runs_setup() {
    let (root, wt) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    std::fs::create_dir_all(root.path().join(".warpforge/worktrees")).unwrap();
    write(root.path(), "target/debug/app", "bin");
    let config = seed_then_setup(&["target"]);
    let timeout = Duration::from_secs(10);
    let out = apply(root.path(), wt.path(), "t_1", &config, unsupported, timeout).await;
    assert_eq!(out, None);
    assert!(wt.path().join("ran").exists());
    assert!(!wt.path().join("target").exists());
}
