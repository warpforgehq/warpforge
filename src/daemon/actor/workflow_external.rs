use std::path::Path;

use crate::daemon::workflow::{StageKind, WorkflowRun};

pub(super) async fn checkpoint(
    run: &mut WorkflowRun,
    stage: StageKind,
    worktree: Option<&str>,
) -> Result<(), String> {
    let Some(checkpoint) = run.external_review.as_mut() else {
        return Ok(());
    };
    let worktree = Path::new(worktree.ok_or("external Factory requires an isolated worktree")?);
    if checkpoint.base_sha.is_empty() {
        checkpoint.base_sha =
            crate::external_mcp::verify::git_text(worktree, &["rev-parse", "HEAD"]).await?;
    }
    if stage == StageKind::Fix {
        checkpoint.tree_sha = None;
    } else if stage == StageKind::Review {
        let tree = crate::external_mcp::verify::review_tree(worktree).await?;
        if checkpoint
            .tree_sha
            .as_ref()
            .is_some_and(|prior| *prior != tree)
        {
            return Err("the candidate changed while independent review was interrupted".into());
        }
        checkpoint.tree_sha = Some(tree);
    }
    Ok(())
}

pub(super) async fn reviewer_preserved_candidate(
    run: &WorkflowRun,
    worktree: Option<&str>,
) -> Result<(), String> {
    let Some(checkpoint) = &run.external_review else {
        return Ok(());
    };
    let worktree = Path::new(worktree.ok_or("independent review lost its isolated worktree")?);
    let tree = crate::external_mcp::verify::review_tree(worktree).await?;
    if checkpoint.tree_sha.as_ref() != Some(&tree) {
        return Err(
            "worktree changed during independent review; the candidate needs a new review".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::diff::testsupport::{git, init_repo};

    #[tokio::test]
    async fn review_round_cannot_change_or_rebind_its_candidate() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path().join("repo");
        init_repo(&repo).await;
        std::fs::write(repo.join("fixture"), "base").unwrap();
        git(&repo, &["add", "fixture"]).await;
        git(&repo, &["commit", "-m", "base"]).await;
        let mut run = WorkflowRun::new(
            "task".into(),
            "fixture".into(),
            crate::external_mcp::workflow().spec.unwrap(),
            "codex".into(),
            None,
            Vec::new(),
            false,
            Default::default(),
        );
        run.external_review = Some(Default::default());
        let path = repo.to_str();
        checkpoint(&mut run, StageKind::Implement, path)
            .await
            .unwrap();
        std::fs::write(repo.join("fixture"), "implemented").unwrap();
        checkpoint(&mut run, StageKind::Review, path).await.unwrap();
        reviewer_preserved_candidate(&run, path).await.unwrap();

        std::fs::write(repo.join("untracked"), "reviewer change").unwrap();
        assert!(reviewer_preserved_candidate(&run, path).await.is_err());
        assert!(checkpoint(&mut run, StageKind::Review, path).await.is_err());

        std::fs::remove_file(repo.join("untracked")).unwrap();
        checkpoint(&mut run, StageKind::Fix, path).await.unwrap();
        std::fs::write(repo.join("fixture"), "fixed by implementation provider").unwrap();
        checkpoint(&mut run, StageKind::Review, path).await.unwrap();
        reviewer_preserved_candidate(&run, path).await.unwrap();
    }
}
