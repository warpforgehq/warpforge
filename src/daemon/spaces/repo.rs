use std::path::{Path, PathBuf};

use super::WorkspaceFolder;

/// Stored realpaths of the snapshot folders that are git checkouts.
pub(crate) fn snapshot_repos(folders: &[WorkspaceFolder]) -> Vec<PathBuf> {
    folders
        .iter()
        .filter(|folder| folder.git)
        .map(|folder| PathBuf::from(&folder.realpath))
        .collect()
}

/// The stored realpath among `repos` that the client's absolute `repo`
/// canonicalises to; anything else is a refusal message.
pub(crate) async fn snapshot_repo(repos: &[PathBuf], repo: &str) -> Result<String, String> {
    let refuse = || format!("{repo} is not a repository of this task's space");
    if !Path::new(repo).is_absolute() {
        return Err(refuse());
    }
    let real = tokio::fs::canonicalize(repo).await.map_err(|_| refuse())?;
    repos
        .iter()
        .find(|known| **known == real)
        .and_then(|known| known.to_str())
        .map(str::to_owned)
        .ok_or_else(refuse)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(path: &Path, git: bool) -> WorkspaceFolder {
        let real = std::fs::canonicalize(path).unwrap();
        WorkspaceFolder {
            name: "infra".into(),
            path: path.to_string_lossy().into_owned(),
            realpath: real.to_string_lossy().into_owned(),
            git,
        }
    }

    #[tokio::test]
    async fn a_snapshot_sibling_is_allowed_by_any_alias() {
        let dir = tempfile::tempdir().unwrap();
        let infra = dir.path().join("infra");
        std::fs::create_dir(&infra).unwrap();
        let repos = snapshot_repos(&[folder(&infra, true)]);
        let alias = dir.path().join("infra/../infra");
        let resolved = snapshot_repo(&repos, alias.to_str().unwrap()).await;
        let expected = std::fs::canonicalize(&infra).unwrap();
        assert_eq!(resolved.unwrap(), expected.to_str().unwrap());
    }

    #[tokio::test]
    async fn a_path_outside_the_snapshot_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let infra = dir.path().join("infra");
        let other = dir.path().join("other");
        std::fs::create_dir(&infra).unwrap();
        std::fs::create_dir(&other).unwrap();
        let repos = snapshot_repos(&[folder(&infra, true)]);
        for repo in [
            other.to_str().unwrap(),
            dir.path().to_str().unwrap(),
            "infra",
            "/definitely/missing",
        ] {
            assert!(snapshot_repo(&repos, repo).await.is_err(), "{repo}");
        }
    }

    #[tokio::test]
    async fn a_folder_that_is_not_a_checkout_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let repos = snapshot_repos(&[folder(dir.path(), false)]);
        let result = snapshot_repo(&repos, dir.path().to_str().unwrap()).await;
        assert!(result.is_err());
    }
}
