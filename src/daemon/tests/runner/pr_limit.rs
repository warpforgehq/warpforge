use super::*;

/// The open pull request limit holds back new starts. Work that was allowed to
/// start is still delivered when another run filled the limit first.
#[tokio::test]
async fn runs_started_under_the_pr_limit_are_both_delivered() {
    let repo = factory_repo("name: placeholder\n").await;
    let reviewer = wf_agent(&repo.dir, "rev.state", "approve");
    let workflow = format!("name: Factory flow\nreview:\n  reviewers:\n    - agent: {reviewer}\n");
    std::fs::write(repo.work.join(".warpforge/workflows/test.yaml"), workflow).unwrap();
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let mut events = daemon.subscribe();
    let opened = fake_opener(&daemon).await;
    let first = create_item(&daemon, "first change", "high").await;
    let second = create_item(&daemon, "second change", "low").await;
    settings(
        &daemon,
        wire::RunnerSettingsPatch {
            max_concurrent: Some(2),
            max_open_prs: Some(1),
            ..running_with(&writing_agent())
        },
    )
    .await;
    enqueue(&daemon, &[&first, &second]).await;

    let mut ended = Vec::new();
    while ended.len() < 2 {
        let run = wait_run(&mut events, "both runs end", |run| {
            matches!(
                run.outcome,
                wire::ItemRunOutcome::Delivered | wire::ItemRunOutcome::DeliveryFailed
            )
        })
        .await;
        if !ended.iter().any(|(id, _, _)| *id == run.id) {
            ended.push((run.id, run.outcome, run.detail));
        }
    }
    assert!(
        ended
            .iter()
            .all(|(_, outcome, _)| *outcome == wire::ItemRunOutcome::Delivered),
        "{ended:?}"
    );
    assert_eq!(opened.lock().unwrap().len(), 2);
    daemon.shutdown().await;
}
