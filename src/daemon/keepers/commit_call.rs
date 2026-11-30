//! Whether a shell tool call creates commits on the checkout's HEAD, the
//! positive evidence ADR 0030 asks of a session before it is the committer.

use std::path::{Path, PathBuf};

const COMMITTING: [&str; 7] = [
    "commit",
    "merge",
    "cherry-pick",
    "revert",
    "am",
    "rebase",
    "pull",
];

/// Where one committing `git` invocation points, as written.
#[derive(Default)]
struct Call<'a> {
    dirs: Vec<&'a str>,
    git_dir: Option<&'a str>,
    work_tree: Option<&'a str>,
}

impl Call<'_> {
    fn redirected(&self) -> bool {
        !self.dirs.is_empty() || self.git_dir.is_some() || self.work_tree.is_some()
    }

    /// The canonical directory the invocation runs on, started from `dir`.
    fn target(&self, dir: &Path) -> Option<PathBuf> {
        let mut target = dir.to_path_buf();
        for to in &self.dirs {
            target.push(unquote(to));
        }
        if let Some(path) = self.work_tree.or(self.git_dir) {
            target.push(unquote(path));
        }
        std::fs::canonicalize(target).ok()
    }
}

/// @param command a tool call's title or command line
/// @param cwd the session's checkout, where the command starts
/// @returns whether one of its `git` invocations runs a committing subcommand
/// on that checkout
pub fn is_commit_command(command: &str, cwd: &Path) -> bool {
    let separators = [';', '&', '|', '\n', '(', ')', '`'];
    let mut dir = Some(cwd.to_path_buf());
    for part in command.split(separators) {
        let words: Vec<&str> = part.split_whitespace().collect();
        if words.first() == Some(&"cd") {
            dir = dir
                .zip(words.get(1))
                .and_then(|(dir, to)| change_dir(&dir, to));
            continue;
        }
        let Some(call) = committing_call(&words) else {
            continue;
        };
        if dir.as_deref() == Some(cwd) && !call.redirected() {
            return true;
        }
        let target = dir.as_deref().and_then(|dir| call.target(dir));
        if target.is_some_and(|target| same_repo(&target, cwd)) {
            return true;
        }
    }
    false
}

fn committing_call<'a>(words: &[&'a str]) -> Option<Call<'a>> {
    let mut call = Call::default();
    let mut words = words.iter().copied();
    let mut program = None;
    for word in words.by_ref() {
        match word.split_once('=') {
            Some(("GIT_DIR", path)) => call.git_dir = Some(path),
            Some(("GIT_WORK_TREE", path)) => call.work_tree = Some(path),
            Some(_) => {}
            None => {
                program = Some(word);
                break;
            }
        }
    }
    let program = program?;
    if program != "git" && !program.ends_with("/git") {
        return None;
    }
    while let Some(word) = words.next() {
        match (word, word.split_once('=')) {
            (_, Some(("--git-dir", path))) => call.git_dir = Some(path),
            (_, Some(("--work-tree", path))) => call.work_tree = Some(path),
            ("-C", _) => call.dirs.push(words.next()?),
            ("--git-dir", _) => call.git_dir = Some(words.next()?),
            ("--work-tree", _) => call.work_tree = Some(words.next()?),
            ("-c" | "--namespace", _) => {
                words.next();
            }
            _ if word.starts_with('-') => {}
            _ => return COMMITTING.contains(&word).then_some(call),
        }
    }
    None
}

/// `cd` into a path the command spells out; `~`, `-` and a bare `cd` are
/// not resolved.
fn change_dir(dir: &Path, to: &str) -> Option<PathBuf> {
    let to = unquote(to);
    if to.is_empty() || to.starts_with(['~', '-']) {
        return None;
    }
    Some(dir.join(to))
}

fn unquote(word: &str) -> &str {
    word.trim_matches(['"', '\''])
}

fn same_repo(target: &Path, cwd: &Path) -> bool {
    let Ok(cwd) = std::fs::canonicalize(cwd) else {
        return false;
    };
    let top = toplevel(&cwd);
    top.is_some() && toplevel(target) == top
}

/// The nearest directory at or above `dir` that holds a `.git`.
fn toplevel(dir: &Path) -> Option<&Path> {
    dir.ancestors().find(|dir| dir.join(".git").exists())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::is_commit_command;

    /// A checkout `repo` with a `src` folder, and a sibling repository `other`.
    fn checkouts() -> (tempfile::TempDir, PathBuf, String) {
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().join("repo");
        let other = root.path().join("other");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::create_dir_all(other.join(".git")).unwrap();
        let other = other.display().to_string();
        (root, repo, other)
    }

    #[test]
    fn committing_invocations_count() {
        let (_root, repo, _) = checkouts();
        let here = repo.display().to_string();
        for command in [
            "git commit -m 'fix the parser'".to_string(),
            "`git commit -am wip`".to_string(),
            "cd src && git add -A && git commit -m x".to_string(),
            format!("git -C {here} -c user.name=x commit --amend"),
            format!("git -C {here}/src commit -m x"),
            format!("cd {here} && git commit -m x"),
            "/usr/bin/git merge feat/y".to_string(),
            "git cherry-pick abc123".to_string(),
        ] {
            assert!(is_commit_command(&command, &repo), "{command}");
        }
    }

    #[test]
    fn other_invocations_do_not() {
        let (_root, repo, _) = checkouts();
        for command in [
            "git status",
            "git log --grep commit",
            "git diff HEAD~1",
            "echo git commit",
            "cargo test",
            "Read src/commit.rs",
        ] {
            assert!(!is_commit_command(command, &repo), "{command}");
        }
    }

    #[test]
    fn commits_into_another_repository_do_not() {
        let (_root, repo, other) = checkouts();
        for command in [
            format!("git -C {other} -c user.name=x commit --amend"),
            format!("git --git-dir={other}/.git commit -m x"),
            format!("git --work-tree {other} commit -m x"),
            format!("GIT_DIR={other}/.git git commit -m x"),
            format!("cd {other} && git commit -m x"),
            "git -C /no/such/repo commit -m x".to_string(),
            "cd ~/elsewhere && git commit -m x".to_string(),
            "cd && git commit -m x".to_string(),
        ] {
            assert!(!is_commit_command(&command, &repo), "{command}");
        }
    }
}
