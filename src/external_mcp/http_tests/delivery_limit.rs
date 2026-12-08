use super::delivery::{reviewed_worktree, seed_completed};
use super::*;

#[tokio::test]
async fn late_delivery_is_refused_at_the_open_pr_limit_and_stays_unauthorized() {
    let fixture = Fixture::new().await;
    let (worktree, _origin) = reviewed_worktree(fixture.root.path(), "t_limit").await;
    let digest = crate::daemon::actor::runner::review_digest(&fixture.project.path, &worktree)
        .await
        .unwrap();
    seed_completed(&fixture, "t_limit", &worktree, digest, false);
    fixture
        .store()
        .save_runner_settings(&RunnerSettings {
            max_open_prs: 0,
            min_free_gb: 10_000,
            ..RunnerSettings::defaults("test")
        })
        .unwrap();
    let daemon = fixture.daemon();
    let (url, service) = fixture.listen(&daemon, false).await;
    let token = Auth::test_token(claims(&format!("{READ} {RUN}")));

    let response: Value = send(
        &url,
        tool("deliver_task", json!({"task_id": "t_limit"}), 1),
        &token,
    )
    .await
    .json()
    .await
    .unwrap();

    assert_eq!(response["result"]["isError"], true, "{response}");
    assert!(response["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("open draft PR limit"));
    assert!(
        !fixture
            .store()
            .external_task("t_limit")
            .unwrap()
            .unwrap()
            .authorize_draft
    );
    service.abort();
    daemon.shutdown().await;
}
