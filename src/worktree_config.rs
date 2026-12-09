//! The optional `worktree:` section of `.warpforge/workspace.yaml`: what to
//! carry into, and run in, every new task worktree.

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorktreeConfig {
    /// Globs, relative to the project root, of files copied into each new
    /// worktree.
    #[serde(default)]
    pub copy: Vec<String>,
    /// Directories, relative to the project root, cloned copy-on-write into
    /// each new worktree; skipped when the filesystem cannot clone.
    #[serde(default)]
    pub seed: Vec<String>,
    /// Shell command run in the new worktree once the files are copied.
    #[serde(default)]
    pub setup: Option<String>,
}

impl WorktreeConfig {
    /// Reject patterns and directories that could reach outside the project
    /// root, and blank commands.
    ///
    /// @returns `Ok` when every pattern is a valid relative glob and every
    /// seed a plain relative directory.
    pub fn validate(&self) -> Result<()> {
        for pattern in &self.copy {
            if pattern.trim().is_empty() {
                bail!("worktree.copy contains an empty pattern");
            }
            if pattern.starts_with('/') || pattern.starts_with('\\') || pattern.contains(':') {
                bail!("worktree.copy pattern `{pattern}` must be relative to the project");
            }
            if pattern.split(['/', '\\']).any(|part| part == "..") {
                bail!("worktree.copy pattern `{pattern}` must not contain `..`");
            }
            if let Err(e) = glob::Pattern::new(pattern) {
                bail!("worktree.copy pattern `{pattern}` is invalid: {e}");
            }
        }
        for dir in &self.seed {
            validate_seed(dir)?;
        }
        if self.setup.as_deref().is_some_and(|s| s.trim().is_empty()) {
            bail!("worktree.setup is empty");
        }
        Ok(())
    }
}

fn validate_seed(dir: &str) -> Result<()> {
    if dir.trim().is_empty() {
        bail!("worktree.seed contains an empty directory");
    }
    if dir.starts_with('/') || dir.starts_with('\\') || dir.contains(':') {
        bail!("worktree.seed directory `{dir}` must be relative to the project");
    }
    if dir.contains(['*', '?', '[', ']', '{', '}']) {
        bail!("worktree.seed directory `{dir}` must be a plain path, not a glob");
    }
    let parts: Vec<&str> = dir.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    if parts.iter().any(|p| *p == ".." || *p == ".") {
        bail!("worktree.seed directory `{dir}` must not contain `.` or `..`");
    }
    // Cloning these would copy repository metadata or every other worktree.
    let blocked = [".git", ".warpforge", ".worktrees"];
    if parts
        .first()
        .is_some_and(|p| blocked.iter().any(|b| p.eq_ignore_ascii_case(b)))
    {
        bail!("worktree.seed directory `{dir}` is not allowed");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::WorkspaceConfig;

    fn parse(yaml: &str) -> Result<WorktreeConfig> {
        let config: WorkspaceConfig = serde_yaml::from_str(yaml)?;
        let wt = config.worktree.unwrap_or_default();
        wt.validate()?;
        Ok(wt)
    }

    #[test]
    fn section_is_optional() {
        assert_eq!(parse("name: p\n").unwrap(), WorktreeConfig::default());
    }

    #[test]
    fn parses_copy_and_setup() {
        let wt = parse(
            "name: p\nworktree:\n  copy: ['.env*', config/local.json]\n  setup: bun install\n",
        )
        .unwrap();
        assert_eq!(wt.copy, vec![".env*", "config/local.json"]);
        assert_eq!(wt.setup.as_deref(), Some("bun install"));
    }

    #[test]
    fn rejects_unknown_keys() {
        assert!(parse("name: p\nworktree:\n  clone: [target]\n").is_err());
    }

    #[test]
    fn parses_seed_directories() {
        let wt = parse("name: p\nworktree:\n  seed: [target, desktop/node_modules/]\n").unwrap();
        assert_eq!(wt.seed, vec!["target", "desktop/node_modules/"]);
    }

    #[test]
    fn rejects_seeds_outside_the_project_or_over_metadata() {
        for bad in [
            "/tmp/x",
            "../x",
            "a/../b",
            ".",
            "./target",
            "",
            "  ",
            "node_*",
            ".git",
            ".warpforge",
            ".warpforge/worktrees",
            ".worktrees/t_1",
            ".GIT",
            ".Warpforge/worktrees",
            "c:/x",
        ] {
            let yaml = format!("name: p\nworktree:\n  seed: ['{bad}']\n");
            assert!(parse(&yaml).is_err(), "{bad} should be rejected");
        }
    }

    #[test]
    fn rejects_patterns_that_leave_the_project() {
        assert!(parse("name: p\nworktree:\n  copy: ['/etc/passwd']\n").is_err());
        assert!(parse("name: p\nworktree:\n  copy: ['../secret']\n").is_err());
        assert!(parse("name: p\nworktree:\n  copy: ['a/../../b']\n").is_err());
    }

    #[test]
    fn rejects_bad_globs_and_blank_values() {
        assert!(parse("name: p\nworktree:\n  copy: ['[']\n").is_err());
        assert!(parse("name: p\nworktree:\n  copy: ['']\n").is_err());
        assert!(parse("name: p\nworktree:\n  setup: '  '\n").is_err());
    }
}
