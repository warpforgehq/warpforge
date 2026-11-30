//! Whether a shell tool call creates commits on the checkout's HEAD, the
//! positive evidence ADR 0030 asks of a session before it is the committer.

const COMMITTING: [&str; 7] = [
    "commit",
    "merge",
    "cherry-pick",
    "revert",
    "am",
    "rebase",
    "pull",
];

const VALUED_OPTIONS: [&str; 5] = ["-C", "-c", "--git-dir", "--work-tree", "--namespace"];

/// @param command a tool call's title or command line
/// @returns whether one of its `git` invocations runs a committing subcommand
pub fn is_commit_command(command: &str) -> bool {
    let separators = [';', '&', '|', '\n', '(', ')', '`'];
    command.split(separators).any(is_commit_part)
}

fn is_commit_part(part: &str) -> bool {
    let mut words = part
        .split_whitespace()
        .skip_while(|word| word.contains('='));
    if !words
        .next()
        .is_some_and(|word| word == "git" || word.ends_with("/git"))
    {
        return false;
    }
    while let Some(word) = words.next() {
        if VALUED_OPTIONS.contains(&word) {
            words.next();
        } else if !word.starts_with('-') {
            return COMMITTING.contains(&word);
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::is_commit_command;

    #[test]
    fn committing_invocations_count() {
        for command in [
            "git commit -m 'fix the parser'",
            "`git commit -am wip`",
            "cd repo && git add -A && git commit -m x",
            "git -C /tmp/repo -c user.name=x commit --amend",
            "/usr/bin/git merge feat/y",
            "git cherry-pick abc123",
        ] {
            assert!(is_commit_command(command), "{command}");
        }
    }

    #[test]
    fn other_invocations_do_not() {
        for command in [
            "git status",
            "git log --grep commit",
            "git diff HEAD~1",
            "echo git commit",
            "cargo test",
            "Read src/commit.rs",
        ] {
            assert!(!is_commit_command(command), "{command}");
        }
    }
}
