use super::*;

pub(super) fn settled(task_id: &str, state: wire::TaskPullState, number: u64) -> Event {
    Event::TaskPullRequest {
        task_id: task_id.to_string(),
        pull_request: Some(wire::TaskPullRequest {
            number,
            title: "t".into(),
            url: format!("https://github.com/o/r/pull/{number}"),
            state,
            checks: None,
            head_oid: None,
            author: None,
            failed_checks: Vec::new(),
            open_comments: Vec::new(),
        }),
    }
}

/// A successful pipeline is committed on its task branch, pushed and opened
/// as a draft; the open pull request holds the next item back; merging marks
/// the item done, and a pull request closed unmerged sends its item back.
#[tokio::test]
async fn a_successful_run_opens_a_draft_pr_and_its_outcome_closes_the_item() {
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
            max_open_prs: Some(1),
            ..running_with(&writing_agent())
        },
    )
    .await;
    enqueue(&daemon, &[&first, &second]).await;

    let delivered = wait_run(&mut events, "first delivered", |run| {
        run.item_id == first.id && run.outcome == wire::ItemRunOutcome::Delivered
    })
    .await;
    assert_eq!(delivered.pr_number, Some(7));
    assert_eq!(delivered.rounds, 1);
    assert_eq!(
        delivered.cost_usd,
        Some(0.5),
        "the implement session reported $0.50"
    );
    assert!(delivered.finished_at.is_some() && delivered.pr_opened_at.is_some());
    let task_id = delivered.task_id.clone().unwrap();
    {
        let opened = opened.lock().unwrap();
        let (title, body, base) = &opened[0];
        assert_eq!(title, "first change");
        assert!(body.starts_with("Backlog item #1"), "{body}");
        assert!(body.contains("IMPL-DONE"), "{body}");
        assert_eq!(base.as_deref(), Some("main"));
    }
    assert_eq!(
        commit_message(&repo.origin, &task_id),
        "feat: add the Factory output file"
    );
    let held = wait_status(&daemon, "open pull request holds the queue", |s| {
        s.hold == Some(wire::RunnerWait::OpenPrs { open: 1, limit: 1 })
    })
    .await;
    assert_eq!(
        entry(&held, &first).unwrap().state,
        wire::RunnerEntryState::Delivered
    );
    assert_eq!(
        entry(&held, &second).unwrap().state,
        wire::RunnerEntryState::Queued
    );
    assert_eq!(item_status(&daemon, &first.id).await, "waiting");

    daemon
        .event_tx
        .send(settled(&task_id, wire::TaskPullState::Merged, 7))
        .ok()
        .expect("the bridge listens");
    let merged = wait_run(&mut events, "first merged", |run| {
        run.id == delivered.id && run.outcome == wire::ItemRunOutcome::Merged
    })
    .await;
    assert!(merged.merged_at.is_some());
    assert_eq!(item_status(&daemon, &first.id).await, "done");

    let second_run = wait_run(&mut events, "second delivered", |run| {
        run.item_id == second.id && run.outcome == wire::ItemRunOutcome::Delivered
    })
    .await;
    let second_task = second_run.task_id.clone().unwrap();
    daemon
        .event_tx
        .send(settled(&second_task, wire::TaskPullState::Closed, 8))
        .ok()
        .expect("the bridge listens");
    let rejected = wait_run(&mut events, "second rejected", |run| {
        run.id == second_run.id && run.outcome == wire::ItemRunOutcome::Rejected
    })
    .await;
    assert!(rejected.closed_at.is_some());
    assert_eq!(item_status(&daemon, &second.id).await, "todo");
    let empty = status(&daemon).await;
    assert!(empty.entries.is_empty(), "{:?}", empty.entries);
    daemon.shutdown().await;
}

fn commit_message(origin: &Path, task_id: &str) -> String {
    let commit = std::process::Command::new("git")
        .arg("--git-dir")
        .arg(origin)
        .args([
            "log",
            "-1",
            "--format=%B",
            &format!("warpforge/task/{task_id}"),
        ])
        .output()
        .unwrap();
    assert!(commit.status.success());
    String::from_utf8(commit.stdout)
        .unwrap()
        .trim_end()
        .to_string()
}

#[tokio::test]
async fn delivery_keeps_the_subject_when_implementation_continues_after_a_question() {
    let repo = factory_repo("name: placeholder\n").await;
    let reviewer = wf_agent(&repo.dir, "rev.state", "approve");
    let workflow = format!("name: Factory flow\nreview:\n  reviewers:\n    - agent: {reviewer}\n");
    std::fs::write(repo.work.join(".warpforge/workflows/test.yaml"), workflow).unwrap();
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let mut events = daemon.subscribe();
    let _opened = fake_opener(&daemon).await;
    let item = create_item(&daemon, "first change", "high").await;
    settings(&daemon, running_with(&format!("{} --ask", writing_agent()))).await;
    let task_id = enqueue(&daemon, &[&item]).await.created[0].task_id.clone();

    let waiting = wait_for_parent(&mut events, &task_id, "implementer question", |t| {
        t.workflow_run
            .as_ref()
            .and_then(|run| run.waiting.as_ref())
            .is_some_and(|wait| wait.kind == wire::WorkflowWaitKind::Question)
    })
    .await;
    let barrier_id = waiting.workflow_run.unwrap().waiting.unwrap().barrier_id;
    let (tx, rx) = tokio::sync::oneshot::channel();
    daemon
        .send(Command::WorkflowReply {
            task: task_id.clone(),
            message: "Use the default name".into(),
            barrier_id,
            reply: tx,
        })
        .await;
    rx.await.unwrap().expect("reply accepted");
    wait_run(&mut events, "delivered", |run| {
        run.task_id.as_deref() == Some(task_id.as_str())
            && run.outcome == wire::ItemRunOutcome::Delivered
    })
    .await;

    assert_eq!(
        commit_message(&repo.origin, &task_id),
        "feat: add the Factory output file"
    );
    daemon.shutdown().await;
}

/// A failed pipeline and one that changed nothing both end without a pull
/// request, send the item back to `todo`, record the attempt, and never retry.
#[tokio::test]
async fn failed_and_empty_runs_send_the_item_back_without_a_retry() {
    let repo = factory_repo("name: placeholder\n").await;
    // The first review approves an empty change; every later one is prose
    // with no verdict, which fails the second pipeline.
    let reviewer = wf_agent(&repo.dir, "rev.state", "approve garbage");
    let workflow = format!("name: Empty flow\nreview:\n  reviewers:\n    - agent: {reviewer}\n");
    std::fs::write(repo.work.join(".warpforge/workflows/test.yaml"), workflow).unwrap();
    let lead = wf_agent(&repo.dir, "lead.state", "impl");
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let mut events = daemon.subscribe();
    let opened = fake_opener(&daemon).await;
    let empty = create_item(&daemon, "nothing to do", "high").await;
    let broken = create_item(&daemon, "no verdict", "low").await;
    settings(&daemon, running_with(&lead)).await;
    enqueue(&daemon, &[&empty, &broken]).await;

    let no_changes = wait_run(&mut events, "no changes", |run| {
        run.item_id == empty.id && run.outcome == wire::ItemRunOutcome::NoChanges
    })
    .await;
    assert!(no_changes.pr_url.is_none());
    let failed = wait_run(&mut events, "failed", |run| {
        run.item_id == broken.id && run.outcome == wire::ItemRunOutcome::Failed
    })
    .await;
    assert!(failed.detail.unwrap().contains("the pipeline failed"));
    assert!(failed.finished_at.is_some());
    assert!(opened.lock().unwrap().is_empty());
    assert_eq!(item_status(&daemon, &empty.id).await, "todo");
    assert_eq!(item_status(&daemon, &broken.id).await, "todo");

    daemon.send(Command::Runner(RunnerCommand::Tick)).await;
    let after = status(&daemon).await;
    assert!(
        after.entries.is_empty(),
        "nothing is retried: {:?}",
        after.entries
    );
    assert_eq!(after.dispatched_today, 2);
    let runs = ask(&daemon, |reply| RunnerCommand::Runs {
        project: "demo".into(),
        limit: None,
        reply,
    })
    .await
    .unwrap();
    assert_eq!(runs.len(), 2);
    assert!(runs.iter().all(|run| run.outcome.is_final()));
    daemon.shutdown().await;
}

/// With the pull request turned off a Factory task is the old workflow: the
/// pipeline runs and the change stays uncommitted for a person.
#[tokio::test]
async fn a_task_without_a_pull_request_leaves_the_change_uncommitted() {
    let repo = factory_repo("name: placeholder\n").await;
    let reviewer = wf_agent(&repo.dir, "rev.state", "approve");
    let workflow = format!("name: Plain flow\nreview:\n  reviewers:\n    - agent: {reviewer}\n");
    std::fs::write(repo.work.join(".warpforge/workflows/test.yaml"), workflow).unwrap();
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let mut events = daemon.subscribe();
    let opened = fake_opener(&daemon).await;
    let item = create_item(&daemon, "keep it local", "none").await;
    settings(&daemon, running_with(&writing_agent())).await;
    let config = wire::FactoryConfig {
        deliver: false,
        ..wire::FactoryConfig::default()
    };
    let result = enqueue_with(&daemon, &[&item], config).await;
    let task_id = result.created[0].task_id.clone();
    let queued = find_task(&daemon, &task_id).await.unwrap();
    assert!(!queued.prompt.contains("[Factory run"), "{}", queued.prompt);

    let completed = wait_run(&mut events, "completed", |run| {
        run.task_id.as_deref() == Some(task_id.as_str())
            && run.outcome == wire::ItemRunOutcome::Completed
    })
    .await;
    assert!(!completed.deliver);
    assert!(completed.pr_url.is_none());
    assert!(opened.lock().unwrap().is_empty());
    assert!(origin_branches(&repo.origin).trim().is_empty());
    let task = find_task(&daemon, &task_id).await.unwrap();
    assert_eq!(task.status, TaskStatus::Waiting);
    let report = task.workflow_run.and_then(|w| w.report).unwrap_or_default();
    assert!(report.contains("commit when ready"), "{report}");
    let worktree = task.worktree.expect("ran in a background copy");
    let status = std::process::Command::new("git")
        .arg("-C")
        .arg(&worktree)
        .args(["status", "--porcelain"])
        .output()
        .unwrap();
    assert!(
        !String::from_utf8_lossy(&status.stdout).trim().is_empty(),
        "the change is left uncommitted"
    );
    assert!(status_of_entries(&daemon).await.is_empty());
    assert_eq!(item_status(&daemon, &item.id).await, "in_progress");
    daemon.shutdown().await;
}

async fn status_of_entries(daemon: &DaemonHandle) -> Vec<wire::RunnerEntry> {
    status(daemon).await.entries
}

/// A task that carries a backlog link without a session, for the merged
/// transition on tasks the Factory did not schedule.
async fn linked_task(daemon: &DaemonHandle, item_id: &str) -> String {
    let (tx, rx) = tokio::sync::oneshot::channel();
    daemon
        .send(Command::CreateTask {
            project: "demo".into(),
            kind: Default::default(),
            prompt: "work".into(),
            agent: "cat".into(),
            tags: Vec::new(),
            include_runtime_context: false,
            worktree: false,
            worktree_base: Default::default(),
            parent_task_id: None,
            attachments: Vec::new(),
            default_model: None,
            config_overrides: Default::default(),
            backlog_item_id: Some(item_id.to_string()),
            origin: None,
            start: false,
            advisor: None,
            smith_id: None,
            checkout: None,
            reply: tx,
        })
        .await;
    rx.await.unwrap()
}

async fn item_from_source(daemon: &DaemonHandle, title: &str, source: &str) -> wire::BacklogItem {
    let (tx, rx) = tokio::sync::oneshot::channel();
    daemon
        .send(Command::BacklogCreate {
            item: crate::daemon::backlog::NewItem {
                project: "demo".into(),
                title: title.into(),
                body: format!("Do {title}."),
                source: source.into(),
                ..Default::default()
            },
            reply: tx,
        })
        .await;
    rx.await.unwrap().expect("item created")
}

async fn item_snapshot(daemon: &DaemonHandle, id: &str) -> wire::BacklogItem {
    let (tx, rx) = tokio::sync::oneshot::channel();
    daemon
        .send(Command::BacklogList {
            project: "demo".into(),
            query: crate::daemon::backlog::Query {
                page_size: 100,
                sort_by: "number".into(),
                ..Default::default()
            },
            reply: tx,
        })
        .await;
    let page = rx.await.unwrap().unwrap();
    page.items
        .into_iter()
        .find(|item| item.id == id)
        .expect("item exists")
}

async fn wait_item_done(daemon: &DaemonHandle, id: &str) -> wire::BacklogItem {
    timeout(Duration::from_secs(10), async {
        loop {
            let item = item_snapshot(daemon, id).await;
            if item.status == "done" {
                break item;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the item is marked done")
}

async fn reopen(daemon: &DaemonHandle, id: &str) {
    let (tx, rx) = tokio::sync::oneshot::channel();
    daemon
        .send(Command::BacklogUpdate {
            patch: crate::daemon::backlog::ItemPatch {
                item_id: id.to_string(),
                project: "demo".into(),
                status: Some("todo".into()),
                ..Default::default()
            },
            reply: tx,
        })
        .await;
    rx.await.unwrap().expect("item reopened");
}

async fn settle(daemon: &DaemonHandle, task_id: &str, number: u64) {
    daemon
        .event_tx
        .send(settled(task_id, wire::TaskPullState::Merged, number))
        .ok()
        .expect("the bridge listens");
}

/// A merge closes the local item linked through the task, with a note naming
/// the pull request, even when the Factory did not schedule the task.
#[tokio::test]
async fn a_merge_closes_a_linked_local_item() {
    let repo = factory_repo("name: placeholder\n").await;
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let item = create_item(&daemon, "ship it", "high").await;
    let task_id = linked_task(&daemon, &item.id).await;

    settle(&daemon, &task_id, 77).await;

    let closed = wait_item_done(&daemon, &item.id).await;
    assert!(
        closed.body.ends_with("Closed: merged in #77"),
        "{}",
        closed.body
    );
    daemon.shutdown().await;
}

/// An imported item keeps the status its tracker owns.
#[tokio::test]
async fn a_merge_leaves_an_imported_item_alone() {
    let repo = factory_repo("name: placeholder\n").await;
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let imported = item_from_source(&daemon, "from the tracker", "github").await;
    let imported_task = linked_task(&daemon, &imported.id).await;
    let local = create_item(&daemon, "local", "low").await;
    let local_task = linked_task(&daemon, &local.id).await;

    settle(&daemon, &imported_task, 78).await;
    settle(&daemon, &local_task, 79).await;
    wait_item_done(&daemon, &local.id).await;

    let untouched = item_snapshot(&daemon, &imported.id).await;
    assert_eq!(untouched.status, "todo");
    assert_eq!(untouched.body, "Do from the tracker.");
    daemon.shutdown().await;
}

/// A second merged transition for the same pull request appends nothing.
#[tokio::test]
async fn closing_a_merged_item_is_idempotent() {
    let repo = factory_repo("name: placeholder\n").await;
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let item = create_item(&daemon, "ship it", "high").await;
    let task_id = linked_task(&daemon, &item.id).await;
    let other = create_item(&daemon, "another", "low").await;
    let other_task = linked_task(&daemon, &other.id).await;

    settle(&daemon, &task_id, 77).await;
    wait_item_done(&daemon, &item.id).await;
    settle(&daemon, &task_id, 77).await;
    settle(&daemon, &other_task, 78).await;
    wait_item_done(&daemon, &other.id).await;

    let closed = item_snapshot(&daemon, &item.id).await;
    assert_eq!(closed.status, "done");
    assert_eq!(closed.body.matches("Closed: merged in #77").count(), 1);
    daemon.shutdown().await;
}

/// Reopening a closed item sticks: the note is still there, so a later
/// merged transition for the same pull request leaves the item as the user
/// set it.
#[tokio::test]
async fn a_reopened_item_stays_open() {
    let repo = factory_repo("name: placeholder\n").await;
    let daemon = Daemon::spawn(
        repo.projects.clone(),
        Store::open_at(std::path::Path::new(":memory:")).ok(),
    );
    let item = create_item(&daemon, "ship it", "high").await;
    let task_id = linked_task(&daemon, &item.id).await;

    settle(&daemon, &task_id, 77).await;
    wait_item_done(&daemon, &item.id).await;
    reopen(&daemon, &item.id).await;

    let barrier = create_item(&daemon, "another", "low").await;
    let barrier_task = linked_task(&daemon, &barrier.id).await;
    settle(&daemon, &task_id, 77).await;
    settle(&daemon, &barrier_task, 78).await;
    wait_item_done(&daemon, &barrier.id).await;

    let reopened = item_snapshot(&daemon, &item.id).await;
    assert_eq!(reopened.status, "todo");
    assert_eq!(reopened.body.matches("Closed: merged in #77").count(), 1);
    daemon.shutdown().await;
}
