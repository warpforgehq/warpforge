//! The Changes rail's read of one checkout: tracked and untracked changes,
//! optionally the ignored list, and the current branch.

use warpforge_protocol as wire;

use super::working::{current_branch, ignored_files, tracked_diff, untracked_diff};

pub async fn task_diff(repo: &str, task_id: String, include_ignored: bool) -> wire::TaskDiff {
    let tracked = tracked_diff(repo).await.unwrap_or_default();
    let (untracked, untracked_available) = match untracked_diff(repo).await {
        Ok(u) => (u, true),
        Err(_) => (Vec::new(), false),
    };
    let untracked_paths = untracked.iter().map(|f| f.path.clone()).collect();
    let mut files = tracked;
    files.extend(untracked);
    let (ignored, ignored_truncated, ignored_available) = if include_ignored {
        match ignored_files(repo).await {
            // A failed scan is "unavailable", not "empty" — same contract as
            // untracked.
            Ok((list, truncated)) => (list, truncated, true),
            Err(_) => (Vec::new(), false, false),
        }
    } else {
        (Vec::new(), false, true)
    };
    let branch = current_branch(repo).await;
    wire::TaskDiff {
        task_id,
        files,
        untracked_paths,
        untracked_available,
        ignored,
        ignored_truncated,
        ignored_available,
        branch,
    }
}
