//! The commit-message prompt over several repositories of a space.

use super::prompt::{clamp, COMMIT_INSTRUCTION};

/// The `text.generate` commit-message prompt for several checkouts, given as
/// `(name, path)`: each one's `git diff HEAD` under a header naming it.
/// Checkouts with no tracked changes are left out.
pub(crate) async fn build_commit_prompt_for_repos(
    repos: &[(String, String)],
) -> Result<String, String> {
    let mut parts = Vec::new();
    for (name, path) in repos {
        let out = tokio::process::Command::new("git")
            .args(["-C", path, "diff", "HEAD"])
            .output()
            .await
            .map_err(|e| format!("git failed to run: {e}"))?;
        let diff = String::from_utf8_lossy(&out.stdout);
        if out.status.success() && !diff.trim().is_empty() {
            parts.push(format!("----- {name}: git diff HEAD -----\n{diff}"));
        }
    }
    if parts.is_empty() {
        return Err("no changes to describe".to_string());
    }
    Ok(format!(
        "{COMMIT_INSTRUCTION}\n\n{}",
        clamp(parts.join("\n"))
    ))
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::process::Command;

    use super::build_commit_prompt_for_repos;

    fn repo(path: &Path, file: &str) {
        std::fs::create_dir(path).unwrap();
        std::fs::write(path.join(file), "one\n").unwrap();
        for args in [
            &["init", "-q"][..],
            &["add", "."],
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "initial",
            ],
        ] {
            let status = Command::new("git")
                .args(args)
                .current_dir(path)
                .status()
                .unwrap();
            assert!(status.success());
        }
        std::fs::write(path.join(file), "two\n").unwrap();
    }

    #[tokio::test]
    async fn the_prompt_holds_every_changed_repository_under_its_name() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("app");
        let infra = dir.path().join("infra");
        repo(&app, "api.ts");
        repo(&infra, "values.yaml");
        let repos = [
            ("app".to_string(), app.to_string_lossy().into_owned()),
            ("infra".to_string(), infra.to_string_lossy().into_owned()),
        ];
        let prompt = build_commit_prompt_for_repos(&repos).await.unwrap();
        assert!(prompt.contains("----- app: git diff HEAD -----"));
        assert!(prompt.contains("----- infra: git diff HEAD -----"));
        assert!(prompt.contains("values.yaml"));
        let clean = [(
            "empty".to_string(),
            dir.path().to_string_lossy().into_owned(),
        )];
        assert!(build_commit_prompt_for_repos(&clean).await.is_err());
    }
}
