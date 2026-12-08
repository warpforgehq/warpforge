//! Changed-file metadata and one bounded diff from a task's own worktree,
//! using the same git reads as `diff.get`. Only a file git reports as changed
//! can be named, and a symlink is never followed.

use std::path::Path;
use std::time::UNIX_EPOCH;

use serde_json::{json, Value};
use warpforge_protocol as wire;

use crate::daemon::diff::{tracked_diff, untracked_paths};
use crate::external_mcp::redact::{sensitive_file, show, Keep};

const FILES: usize = 200;
const DIFF: usize = 12_000;
/// Untracked files above this are listed but not read.
const READABLE: u64 = 256 * 1024;

pub(super) struct Changes {
    pub(super) list: Value,
    pub(super) diff: Option<Value>,
}

struct Entry {
    path: String,
    status: wire::FileDiffStatus,
    tracked: Option<wire::FileDiff>,
    size: Option<u64>,
    modified_at: Option<u64>,
    symlink: bool,
}

fn unavailable(reason: &str, diff_requested: bool) -> Changes {
    let section = json!({ "status": "unavailable", "reason": reason });
    Changes {
        diff: diff_requested.then(|| section.clone()),
        list: section,
    }
}

async fn git(worktree: &str, args: &[&str]) -> Option<String> {
    let out = tokio::process::Command::new("git")
        .arg("-C")
        .arg(worktree)
        .args(args)
        .output()
        .await
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// The text of a regular file that really lives inside `worktree`.
fn read_inside(worktree: &str, path: &str) -> Option<String> {
    let full = Path::new(worktree).join(path);
    let meta = std::fs::symlink_metadata(&full).ok()?;
    let inside = full
        .canonicalize()
        .ok()?
        .starts_with(Path::new(worktree).canonicalize().ok()?);
    if !meta.is_file() || meta.len() > READABLE || !inside {
        return None;
    }
    std::fs::read_to_string(full)
        .ok()
        .filter(|text| !text.contains('\0'))
}

fn counts(diff: &wire::FileDiff) -> (usize, usize) {
    let lines = || diff.hunks.iter().flat_map(|hunk| &hunk.lines);
    (
        lines().filter(|line| line.starts_with('+')).count(),
        lines().filter(|line| line.starts_with('-')).count(),
    )
}

fn diff_of(worktree: &str, entry: &Entry) -> Value {
    let withheld =
        |reason: &str| json!({ "status": "unavailable", "path": entry.path, "reason": reason });
    if sensitive_file(&entry.path) {
        return withheld("contents of files with sensitive names are never returned");
    }
    if entry.symlink {
        return withheld("symlinks are not followed");
    }
    let text = match &entry.tracked {
        Some(diff) => diff
            .hunks
            .iter()
            .map(|hunk| {
                format!(
                    "@@ -{},{} +{},{} @@\n{}",
                    hunk.old_start,
                    hunk.old_lines,
                    hunk.new_start,
                    hunk.new_lines,
                    hunk.lines.join("\n")
                )
            })
            .collect::<Vec<_>>()
            .join("\n"),
        None => match read_inside(worktree, &entry.path) {
            Some(text) => text
                .lines()
                .map(|line| format!("+{line}"))
                .collect::<Vec<_>>()
                .join("\n"),
            None => return withheld("binary, too large or unreadable"),
        },
    };
    if text.is_empty() {
        return withheld("git reports no text change (binary or mode only)");
    }
    let shown = show(&text, Some(worktree), DIFF, Keep::Start);
    json!({
        "status": "available",
        "path": entry.path,
        "text": shown.text,
        "truncated": shown.truncated,
        "redacted": shown.redacted,
    })
}

pub(super) async fn changes(
    worktree: Option<String>,
    base: Option<String>,
    diff_path: Option<String>,
) -> Result<Changes, String> {
    let wanted = diff_path.is_some();
    let Some(worktree) = worktree else {
        return Ok(unavailable("the task has no worktree yet", wanted));
    };
    if !Path::new(&worktree).is_dir() {
        return Ok(unavailable("the task worktree no longer exists", wanted));
    }
    // `tracked_diff` reads a failed git as "no changes"; tell them apart here.
    if git(&worktree, &["rev-parse", "--verify", "HEAD"])
        .await
        .is_none()
    {
        return Ok(unavailable("git cannot read the task worktree", wanted));
    }
    let (Ok(tracked), Ok(untracked)) = (
        tracked_diff(&worktree).await,
        untracked_paths(&worktree).await,
    ) else {
        return Ok(unavailable("git could not scan the task worktree", wanted));
    };
    let ahead = match base {
        Some(base) if !base.starts_with('-') => git(
            &worktree,
            &["rev-list", "--count", &format!("{base}..HEAD")],
        )
        .await
        .and_then(|count| count.parse::<u64>().ok()),
        _ => None,
    };

    let entry = |path: String, status, tracked| {
        let meta = std::fs::symlink_metadata(Path::new(&worktree).join(&path)).ok();
        Entry {
            symlink: meta.as_ref().is_some_and(|m| m.file_type().is_symlink()),
            size: meta.as_ref().filter(|m| m.is_file()).map(|m| m.len()),
            modified_at: meta
                .and_then(|m| m.modified().ok())
                .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
                .map(|at| at.as_secs()),
            path,
            status,
            tracked,
        }
    };
    let mut entries: Vec<Entry> = tracked
        .into_iter()
        .map(|diff| entry(diff.path.clone(), diff.status, Some(diff)))
        .chain(
            untracked
                .into_iter()
                .map(|path| entry(path, wire::FileDiffStatus::Added, None)),
        )
        .collect();
    // Newest first, so a long list still shows what was just produced.
    entries.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.path.cmp(&b.path))
    });

    let diff = match diff_path {
        Some(path) => {
            let entry = entries
                .iter()
                .find(|entry| entry.path == path)
                .ok_or("diff_path is not a changed file of this task")?;
            Some(diff_of(&worktree, entry))
        }
        None => None,
    };
    let total = entries.len();
    let files: Vec<Value> = entries
        .iter()
        .take(FILES)
        .map(|entry| {
            let counted = entry.tracked.as_ref().map(counts);
            json!({
                "path": entry.path,
                "status": entry.status,
                "tracked": entry.tracked.is_some(),
                "additions": counted.map(|(added, _)| added),
                "deletions": counted.map(|(_, removed)| removed),
                "size_bytes": entry.size,
                "modified_at": entry.modified_at,
                "symlink": entry.symlink,
            })
        })
        .collect();
    Ok(Changes {
        list: json!({
            "status": if total == 0 { "empty" } else { "available" },
            "compared_to": "HEAD of the task worktree; ignored files are not listed",
            "commits_ahead_of_base": ahead,
            "total": total,
            "truncated": total > FILES,
            "files": files,
        }),
        diff,
    })
}
