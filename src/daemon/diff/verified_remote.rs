use anyhow::{anyhow, bail, Result};

use super::git;
use super::remote::{gh, open_pr};

/// Push the reviewed commit to the one Factory branch using the checked origin.
pub(crate) async fn push_verified_candidate(repo: &str, branch: &str, sha: &str) -> Result<()> {
    let refspec = format!("{sha}:refs/heads/{branch}");
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(90),
        git(repo, &["push", "origin", &refspec]),
    )
    .await??;
    if !out.status.success() {
        bail!("GitHub push failed; check the task branch and verify Git authentication");
    }
    Ok(())
}

pub(crate) async fn open_verified_draft(
    repo: &str,
    repository: &str,
    branch: &str,
    base: &str,
    title: &str,
    body: &str,
) -> Result<String> {
    let target = format!("github.com/{repository}");
    let opened = tokio::time::timeout(
        std::time::Duration::from_secs(40),
        open_pr(repo, title, body, Some(base), true, Some((&target, branch))),
    )
    .await?;
    opened
}

pub(crate) async fn find_verified_draft(
    repo: &str,
    repository: &str,
    branch: &str,
    base: &str,
    sha: &str,
) -> Result<Option<String>> {
    let owner = repository
        .split_once('/')
        .ok_or_else(|| anyhow!("invalid approved repository"))?
        .0;
    let endpoint = format!("repos/{repository}/pulls");
    let head = format!("head={owner}:{branch}");
    let base_filter = format!("base={base}");
    let args = [
        "api",
        "--hostname",
        "github.com",
        "-X",
        "GET",
        &endpoint,
        "-f",
        &head,
        "-f",
        &base_filter,
        "-f",
        "state=all",
        "-f",
        "per_page=100",
    ];
    let result =
        tokio::time::timeout(std::time::Duration::from_secs(20), gh(repo, &args)).await??;
    if !result.status.success() {
        bail!("cannot reconcile GitHub draft identity; check gh auth status and repository access");
    }
    match_verified_draft(&result.stdout, repository, branch, base, sha)
}

fn match_verified_draft(
    response: &[u8],
    repository: &str,
    branch: &str,
    base: &str,
    sha: &str,
) -> Result<Option<String>> {
    let pulls: Vec<serde_json::Value> = serde_json::from_slice(response)?;
    let mut matching = pulls.iter().filter(|pr| {
        let identity = |side: &str| {
            pr[side]["repo"]["full_name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case(repository))
        };
        identity("base")
            && identity("head")
            && pr["base"]["ref"] == base
            && pr["head"]["ref"] == branch
    });
    let Some(pr) = matching.next() else {
        return Ok(None);
    };
    if matching.next().is_some()
        || pr["head"]["sha"] != sha
        || pr["draft"] != true
        || pr["state"] != "open"
    {
        bail!("another pull request already uses this Factory base and head; check GitHub before retrying");
    }
    let number = pr["number"]
        .as_u64()
        .ok_or_else(|| anyhow!("GitHub did not report the draft number"))?;
    Ok(Some(format!(
        "https://github.com/{repository}/pull/{number}"
    )))
}

#[cfg(test)]
mod verified_draft_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resolves_only_the_expected_repository_base_head_and_candidate() {
        let pr = json!({
            "number": 17, "draft": true, "state": "open",
            "base": {"ref": "main", "repo": {"full_name":"owner/repo"}},
            "head": {"ref": "warpforge/task/a", "sha": "first", "repo": {"full_name":"owner/repo"}}
        });
        let find = |prs: Vec<serde_json::Value>, sha| {
            match_verified_draft(
                &serde_json::to_vec(&prs).unwrap(),
                "owner/repo",
                "warpforge/task/a",
                "main",
                sha,
            )
        };
        assert_eq!(
            find(vec![pr.clone()], "first").unwrap().unwrap(),
            "https://github.com/owner/repo/pull/17"
        );
        assert!(find(vec![pr.clone()], "other").is_err());
        assert!(find(vec![pr.clone(), pr.clone()], "first").is_err());
        let mut fork = pr.clone();
        fork["head"]["repo"]["full_name"] = json!("someone/repo");
        assert_eq!(find(vec![fork], "first").unwrap(), None);
        let mut closed = pr;
        closed["state"] = json!("closed");
        assert!(find(vec![closed], "first").is_err());
    }
}
