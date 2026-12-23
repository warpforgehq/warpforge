//! Descendants share branch ownership with their root orchestrator.
use super::checkout::{move_checkout_head, on_branch, switches, until_branch, until_head};
use super::fixer::{fix_prompts, fix_task, loop_event, until, wake};
use super::*;

#[tokio::test]
async fn child_turn_preserves_root_findings_and_parent_reclaims_after_sibling() {
    let mut setup = setup(&[("review", REVIEW)], |_| {
        let mut child = task("t_child", None);
        child.parent_task_id = Some("t_middle".into());
        let mut middle = task("t_middle", None);
        middle.parent_task_id = Some("t_parent".into());
        vec![
            task("t_parent", None),
            middle,
            child,
            task("t_sibling", None),
        ]
    })
    .await;
    on_branch(&setup, Some("feat/x"));
    commit(&setup, "t_parent").await;
    let (_, findings) = keeper_event(&mut setup, |r| finished(r) && r.task_id == "t_parent").await;
    assert!(!findings.is_empty());

    commit(&setup, "t_child").await;
    // The child's commit nudges once and moves HEAD. Let the daemon arm that
    // nudge before HEAD moves, then wait for the owner's poll of the new HEAD:
    // the one-shot nudge has then landed and cannot race the sibling's.
    ask(&setup, |reply| KeeperCommand::State {
        task_id: "t_child".into(),
        reply,
    })
    .await
    .unwrap();
    move_checkout_head(&setup, "sha2").await;
    until_head(&setup, "t_parent", "sha2").await;
    assert_eq!(
        switches(&setup.daemon, "t_parent").await.branch.as_deref(),
        Some("feat/x")
    );
    assert_eq!(switches(&setup.daemon, "t_child").await.branch, None);
    let state = ask(&setup, |reply| KeeperCommand::State {
        task_id: "t_parent".into(),
        reply,
    })
    .await
    .unwrap();
    for finding in findings {
        assert_eq!(
            state
                .findings
                .iter()
                .find(|f| f.id == finding.id)
                .unwrap()
                .status,
            wire::KeeperFindingStatus::Open
        );
    }

    move_checkout_head(&setup, "sha3").await;
    commit(&setup, "t_sibling").await;
    until_branch(&setup, "t_sibling", Some("feat/x")).await;
    keeper_event(&mut setup, |r| finished(r) && r.task_id == "t_sibling").await;
    move_checkout_head(&setup, "sha4").await;
    commit(&setup, "t_parent").await;
    until_branch(&setup, "t_parent", Some("feat/x")).await;
    keeper_event(&mut setup, |r| finished(r) && r.task_id == "t_parent").await;
    assert_eq!(switches(&setup.daemon, "t_sibling").await.branch, None);
    setup.daemon.shutdown().await;
}

#[tokio::test]
async fn a_child_with_its_own_worktree_keeps_independent_ownership() {
    let mut setup = setup(&[("review", REVIEW)], |wt| {
        let mut child = task("t_a", Some(wt));
        child.parent_task_id = Some("t_parent".into());
        vec![task("t_parent", None), child]
    })
    .await;
    on_branch(&setup, Some("feat/x"));
    commit(&setup, "t_parent").await;
    keeper_event(&mut setup, |r| finished(r) && r.task_id == "t_parent").await;
    commit(&setup, "t_a").await;
    keeper_event(&mut setup, |r| finished(r) && r.task_id == "t_a").await;
    assert_eq!(
        switches(&setup.daemon, "t_parent").await.branch.as_deref(),
        Some("feat/x")
    );
    setup.daemon.shutdown().await;
}

#[tokio::test]
async fn creating_a_pr_claims_an_unowned_branch_for_the_root() {
    let setup = setup(&[("review", REVIEW)], |_| {
        let mut child = task("t_child", None);
        child.parent_task_id = Some("t_parent".into());
        vec![task("t_parent", None), child]
    })
    .await;
    super::ask::ask(&setup, |reply| KeeperCommand::PrCreated {
        task_id: "t_child".into(),
        branch: "feat/ui-created".into(),
        reply,
    })
    .await
    .unwrap();
    assert_eq!(
        switches(&setup.daemon, "t_parent").await.branch.as_deref(),
        Some("feat/ui-created")
    );
    assert_eq!(switches(&setup.daemon, "t_child").await.branch, None);
}

#[tokio::test]
async fn a_fix_waits_for_an_agent_working_in_the_borrowed_worktree() {
    let mut setup = setup(&[("review", REVIEW)], |wt| {
        let mut child = task("t_child", Some(wt));
        child.parent_task_id = Some("t_a".into());
        vec![fix_task("t_a", wt), child]
    })
    .await;
    setup
        .daemon
        .set_task_status("t_child", TaskStatus::Running)
        .await;
    wake(&setup, "hello").await;
    loop_event(&mut setup, |s| {
        s.reason.as_deref() == Some("another session is working in this checkout")
    })
    .await;
    assert!(fix_prompts(&setup).is_empty());

    setup
        .daemon
        .set_task_status("t_child", TaskStatus::Waiting)
        .await;
    setup
        .daemon
        .send(Command::Keepers(KeeperCommand::Poll))
        .await;
    until("the fix prompt", || fix_prompts(&setup).len() == 1).await;
    setup.daemon.shutdown().await;
}
