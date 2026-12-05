use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::deliver::{pr_number, stage_change, Delivery, DeliveryJob};
use crate::daemon::diff;
use crate::daemon::runtime::{store_read, Ask, Persist};
use crate::daemon::store::Store;
use crate::external_mcp::tasks::ReviewCheckpoint;
use crate::external_mcp::verify::{git_text, run_checks, same_candidate, validate_worktree};

pub(super) async fn deliver(
    job: DeliveryJob,
    task_id: &str,
    review: ReviewCheckpoint,
    persist: &Persist,
    store: Option<Arc<Mutex<Store>>>,
) -> Result<Delivery, String> {
    let id = task_id.to_string();
    let (operation, saved) = store_read(store, move |store| {
        anyhow::Ok((store.external_task(&id)?, store.external_verification(&id)?))
    })
    .await
    .ok_or("external delivery database unavailable")?
    .map_err(|_| "could not read external delivery and verification state")?;
    let op = operation.ok_or("this task has no external delivery authorization")?;
    if !op.authorize_draft || op.checks.is_empty() || job.base.as_deref() != Some(&op.base) {
        return Err(
            "task needs its original delivery authorization, base and verification commands".into(),
        );
    }
    let worktree = Path::new(&job.worktree);
    validate_worktree(&op, worktree).await?;
    let reviewed_tree = review
        .tree_sha
        .ok_or("independent review did not checkpoint the candidate")?;
    let staged = stage_change(&job).await?;
    let staged_tree = git_text(worktree, &["write-tree"]).await?;
    if staged_tree != reviewed_tree {
        return Err("the candidate tree changed since independent review; preserve the worktree and review it again".into());
    }
    let base_tree = format!("{}^{{tree}}", review.base_sha);
    if git_text(worktree, &["rev-parse", &base_tree]).await? == reviewed_tree {
        return Ok(Delivery::NoChanges);
    }
    if staged {
        diff::commit_staged(&job.worktree, &job.commit_subject, false)
            .await
            .map_err(|_| "could not commit the reviewed candidate in the task worktree")?;
    }
    let candidate = git_text(worktree, &["rev-parse", "HEAD"]).await?;
    if git_text(worktree, &["rev-parse", "HEAD^{tree}"]).await? != reviewed_tree
        || !same_candidate(worktree, &candidate).await
    {
        return Err("the candidate changed after the review or commit".into());
    }
    git_text(
        worktree,
        &["merge-base", "--is-ancestor", &review.base_sha, &candidate],
    )
    .await?;
    let approved_report = saved.is_some_and(|report| {
        report.worktree == worktree
            && report.candidate_sha == candidate
            && report.checks.len() == op.checks.len()
            && report.checks.iter().all(|check| check.status == "passed")
    });
    if !approved_report {
        let log_root = crate::registry::warpforge_dir().join("external-mcp");
        let report = run_checks(&op, worktree, &candidate, &log_root).await;
        let failure = report
            .checks
            .iter()
            .find(|check| check.status != "passed")
            .map(|check| {
                format!(
                    "required verification {}: see task verification evidence",
                    check.status
                )
            });
        persist
            .ask(Ask::ExternalVerification {
                task_id: task_id.into(),
                report: Box::new(report),
            })
            .await
            .map_err(|_| "could not persist authoritative verification")?;
        if let Some(failure) = failure {
            return Err(failure);
        }
    }

    let branch = format!("warpforge/task/{task_id}");
    let find = || async {
        diff::find_verified_draft(&job.worktree, &op.repository, &branch, &op.base, &candidate)
            .await
            .map_err(|error| error.to_string())
    };
    match find().await {
        Ok(Some(url)) => return Ok(opened(url)),
        Ok(None) => {}
        Err(reason) => return Ok(Delivery::Unconfirmed(reason)),
    }
    validate_worktree(&op, worktree).await?;
    if !same_candidate(worktree, &candidate).await {
        return Err(
            "the candidate changed after verification; inspect the worktree before retrying".into(),
        );
    }
    diff::push_verified_candidate(&job.worktree, &branch, &candidate)
        .await
        .map_err(|error| error.to_string())?;
    // The creation response may have been lost. Treat GitHub's exact
    // repository/base/head result as authoritative in both cases.
    let response = diff::open_verified_draft(
        &job.worktree,
        &op.repository,
        &branch,
        &op.base,
        &job.title,
        &job.body,
    )
    .await;
    for delay in [0, 1, 2] {
        tokio::time::sleep(Duration::from_secs(delay)).await;
        if let Ok(Some(url)) = find().await {
            return Ok(opened(url));
        }
    }
    let reason = if response.is_ok() {
        "GitHub draft creation returned successfully, but its identity is unconfirmed"
    } else {
        "GitHub draft publication is unconfirmed"
    };
    Ok(Delivery::Unconfirmed(reason.into()))
}

fn opened(url: String) -> Delivery {
    Delivery::Opened {
        number: pr_number(&url),
        url,
    }
}
