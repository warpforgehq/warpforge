mod checks;
mod git;

pub(crate) use checks::{run_checks, same_candidate};
pub(crate) use git::{check_repository, git_text, review_tree, validate_worktree};

/// Do not expose raw transcript or command-output lines. Summaries are only
/// retained for review findings, with common credential-bearing forms removed.
pub(crate) fn redact(input: &str) -> String {
    input
        .lines()
        .take(6)
        .map(|line| {
            let lower = line.to_ascii_lowercase();
            if [
                "token",
                "authorization",
                "password",
                "secret",
                "api_key",
                "api-key",
                "credential",
                "private key",
                "bearer ",
                "://",
                "ghp_",
                "github_pat_",
                "sk-",
                "eyj",
            ]
            .iter()
            .any(|marker| lower.contains(marker))
            {
                "[redacted]".to_string()
            } else {
                line.chars().filter(|c| !c.is_control()).take(300).collect()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}
