use std::path::Path;
use std::time::Duration;

use tokio::process::Command;

use crate::external_mcp::config::{github_remote_matches, Config};
use crate::external_mcp::tasks::Operation;

pub async fn git_text(dir: &Path, args: &[&str]) -> Result<String, String> {
    let output = tokio::time::timeout(Duration::from_secs(8), git(dir, args).output())
        .await
        .map_err(|_| "the Git checkout did not respond")?
        .map_err(|_| "git is unavailable")?;
    if !output.status.success() {
        return Err(format!("git {} failed in the registered checkout", args[0]));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn git(dir: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    command
        .args(args)
        .current_dir(dir)
        .kill_on_drop(true)
        .env("GIT_TERMINAL_PROMPT", "0");
    command
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE");
    command
}

async fn validate_origin(dir: &Path, repo: &str) -> Result<(), String> {
    for args in [
        &["remote", "get-url", "--all", "origin"][..],
        &["remote", "get-url", "--push", "--all", "origin"][..],
    ] {
        let url = git_text(dir, args).await?;
        if !github_remote_matches(&url, repo) {
            return Err("the registered checkout's fetch/push origin differs from the approved GitHub repository".into());
        }
    }
    Ok(())
}

pub async fn check_repository(dir: &Path, config: &Config) -> Result<(), String> {
    if dir.canonicalize().ok().as_ref() != Some(&config.project_path) {
        return Err("registered project path differs from the approved canonical path".into());
    }
    let top = git_text(dir, &["rev-parse", "--show-toplevel"]).await?;
    if Path::new(&top).canonicalize().ok().as_ref() != Some(&config.project_path) {
        return Err("approved project path is not a Git checkout root".into());
    }
    validate_origin(dir, &config.repository).await?;
    git_text(
        dir,
        &["check-ref-format", &format!("refs/heads/{}", config.base)],
    )
    .await?;
    Ok(())
}

pub async fn validate_worktree(op: &Operation, worktree: &Path) -> Result<(), String> {
    let expected = crate::daemon::worktree::worktree_path(&op.project_path, &op.task_id);
    if worktree != expected || worktree.canonicalize().ok().as_deref() != Some(worktree) {
        return Err("task is missing its registered isolated worktree".into());
    }
    let list = git_text(&op.project_path, &["worktree", "list", "--porcelain"]).await?;
    let anchor = format!("worktree {}", worktree.display());
    let branch = format!("branch refs/heads/warpforge/task/{}", op.task_id);
    if !list
        .split("\n\n")
        .any(|row| row.lines().next() == Some(&anchor) && row.lines().any(|line| line == branch))
    {
        return Err("Git no longer registers the exact Factory worktree and task branch".into());
    }
    validate_origin(worktree, &op.repository).await
}

/// Hash all tracked and untracked, non-ignored changes without changing the
/// native index. The reviewer sees this worktree; delivery must stage this tree.
pub async fn review_tree(dir: &Path) -> Result<String, String> {
    let scratch = tempfile::tempdir().map_err(|_| "could not create a temporary review index")?;
    let index = scratch.path().join("index");
    let mut tree = String::new();
    for args in [
        &["read-tree", "HEAD"][..],
        &["add", "-A"][..],
        &["write-tree"][..],
    ] {
        let output = tokio::time::timeout(
            Duration::from_secs(30),
            git(dir, args).env("GIT_INDEX_FILE", &index).output(),
        )
        .await
        .map_err(|_| "review Git snapshot timed out")?
        .map_err(|_| "git is unavailable")?;
        if !output.status.success() {
            return Err("could not snapshot the candidate for independent review".into());
        }
        tree = String::from_utf8_lossy(&output.stdout).trim().to_string();
    }
    Ok(tree)
}
