use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;
use tokio::process::Command;

use super::git_text;
use crate::external_mcp::tasks::{CheckResult, Operation, Verification};

const MAX_REPORT_BYTES: u64 = 20 * 1024 * 1024;

pub async fn run_checks(
    op: &Operation,
    worktree: &Path,
    candidate_sha: &str,
    log_root: &Path,
) -> Verification {
    let mut report = Verification {
        worktree: worktree.to_path_buf(),
        candidate_sha: candidate_sha.into(),
        checks: Vec::new(),
    };
    let folder = log_root
        .join(&op.task_id)
        .join(uuid::Uuid::new_v4().simple().to_string());
    let log_dir = private_dir(folder).ok();
    let mut continue_checks = true;
    for (index, check) in op.checks.iter().enumerate() {
        let mut result = CheckResult {
            program: check.program.clone(),
            args: check.args.clone(),
            env: check.env.clone(),
            started_at: chrono::Utc::now().timestamp(),
            finished_at: 0,
            exit_code: None,
            status: "skipped".into(),
            log: None,
            passed: None,
            failed: None,
            skipped: None,
        };
        if continue_checks {
            result.status = "unavailable".into();
            if let Some(dir) = &log_dir {
                let log = dir.join(format!("check-{}.log", index + 1));
                if let Ok((out, err)) = outputs(&log) {
                    result.log = Some(log.clone());
                    let mut command = Command::new(&check.program);
                    command
                        .args(&check.args)
                        .current_dir(worktree)
                        .env_clear()
                        .envs(std::env::vars_os().filter(|(key, _)| {
                            [
                                "PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL",
                            ]
                            .iter()
                            .any(|value| key == *value)
                        }))
                        .envs(&check.env)
                        .stdin(std::process::Stdio::null())
                        .stdout(out)
                        .stderr(err)
                        .kill_on_drop(true);
                    #[cfg(unix)]
                    command.process_group(0);
                    if let Ok(mut child) = command.spawn() {
                        result.status = match tokio::time::timeout(
                            Duration::from_secs(check.timeout_seconds),
                            child.wait(),
                        )
                        .await
                        {
                            Ok(Ok(status)) => {
                                result.exit_code = status.code();
                                if status.success() {
                                    "passed"
                                } else {
                                    "failed"
                                }
                            }
                            Ok(Err(_)) => "unavailable",
                            Err(_) => {
                                #[cfg(unix)]
                                if let Some(pid) = child.id() {
                                    // This child heads its own process group.
                                    unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) };
                                }
                                let _ = child.kill().await;
                                "timed_out"
                            }
                        }
                        .into();
                        count_tests(&mut result, &log);
                        if !same_candidate(worktree, candidate_sha).await {
                            result.status = "candidate_changed".into();
                        }
                    }
                }
            }
        }
        result.finished_at = chrono::Utc::now().timestamp();
        continue_checks = result.status == "passed";
        report.checks.push(result);
    }
    report
}

pub(super) fn private_dir(path: PathBuf) -> std::io::Result<PathBuf> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&path)?;
    Ok(path)
}

fn outputs(path: &Path) -> std::io::Result<(std::fs::File, std::fs::File)> {
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let out = options.open(path)?;
    Ok((out.try_clone()?, out))
}

fn count_tests(result: &mut CheckResult, log: &Path) {
    let script = result.args.first().map(String::as_str);
    let npm = result.program.file_name().and_then(|name| name.to_str()) == Some("npm");
    let is_node = npm && script == Some("test");
    let is_browser = npm && result.args.get(1).is_some_and(|arg| arg == "test:browser");
    if !is_node && !is_browser {
        return;
    }
    let text = std::fs::metadata(log)
        .ok()
        .filter(|meta| meta.len() <= MAX_REPORT_BYTES)
        .and_then(|_| std::fs::read_to_string(log).ok());
    let counts = text.as_deref().and_then(|text| {
        if is_browser {
            let from = text
                .lines()
                .scan(0, |offset, line| {
                    let at = *offset;
                    *offset += line.len() + 1;
                    Some((at, line))
                })
                .find(|(_, line)| line.trim() == "{")?
                .0;
            let value = serde_json::Deserializer::from_str(&text[from..])
                .into_iter::<Value>()
                .next()?
                .ok()?;
            let stats = &value["stats"];
            Some((
                stats["expected"].as_u64()?,
                stats["unexpected"].as_u64()? + stats["flaky"].as_u64()?,
                stats["skipped"].as_u64()?,
            ))
        } else {
            let count = |prefix| {
                text.lines()
                    .rev()
                    .find_map(|line| line.strip_prefix(prefix)?.trim().parse::<u64>().ok())
            };
            Some((
                count("# pass ")?,
                count("# fail ")?,
                count("# skipped ")? + count("# todo ").unwrap_or(0),
            ))
        }
    });
    if let Some((passed, failed, skipped)) = counts {
        result.passed = Some(passed);
        result.failed = Some(failed);
        result.skipped = Some(skipped);
    }
    if result.status == "passed"
        && !counts
            .is_some_and(|(passed, failed, skipped)| passed > 0 && failed == 0 && skipped == 0)
    {
        result.status = "test_evidence_incomplete".into();
    }
}

pub async fn same_candidate(worktree: &Path, candidate_sha: &str) -> bool {
    git_text(worktree, &["rev-parse", "HEAD"]).await.as_deref() == Ok(candidate_sha)
        && git_text(
            worktree,
            &["status", "--porcelain", "--untracked-files=normal"],
        )
        .await
        .as_deref()
            == Ok("")
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::external_mcp::config::Check;

    #[tokio::test]
    async fn evidence_records_failures_and_is_bound_to_the_candidate() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path().join("repo");
        crate::daemon::diff::testsupport::init_repo(&repo).await;
        std::fs::write(repo.join("fixture.txt"), "reviewed\n").unwrap();
        crate::daemon::diff::testsupport::git(&repo, &["add", "fixture.txt"]).await;
        crate::daemon::diff::testsupport::git(&repo, &["commit", "-m", "fixture"]).await;
        let candidate = git_text(&repo, &["rev-parse", "HEAD"]).await.unwrap();
        let checks = ["/usr/bin/true", "/usr/bin/false", "/usr/bin/true"].map(|program| Check {
            program: program.into(),
            args: vec![],
            env: Default::default(),
            timeout_seconds: 10,
        });
        let operation = Operation {
            key: "key".into(),
            fingerprint: "hash".into(),
            task_id: format!("fixture-{}", uuid::Uuid::new_v4()),
            repository: "fixture/test".into(),
            project: "fixture".into(),
            project_path: repo.clone(),
            base: "main".into(),
            authorize_draft: true,
            checks: checks.into(),
        };
        let report = run_checks(&operation, &repo, &candidate, directory.path()).await;
        assert_eq!(report.candidate_sha, candidate);
        assert_eq!(report.worktree, repo);
        assert_eq!(report.checks[0].status, "passed");
        assert_eq!(report.checks[0].exit_code, Some(0));
        assert_eq!(report.checks[1].status, "failed");
        assert_eq!(report.checks[1].exit_code, Some(1));
        assert_eq!(report.checks[2].status, "skipped");
        assert_eq!(report.checks[2].exit_code, None);
        let folder = report.checks[0].log.as_ref().unwrap().parent().unwrap();
        assert!(folder.join("check-2.log").exists());
        assert!(same_candidate(&repo, &candidate).await);
        std::fs::write(repo.join("fixture.txt"), "changed\n").unwrap();
        assert!(!same_candidate(&repo, &candidate).await);
        std::fs::remove_dir_all(folder.parent().unwrap()).unwrap();
    }
}
