//! A lead in a worktree delegates into that same worktree: sub-agents and
//! local pipelines see its uncommitted changes, and never remove it (ADR 0041).

use serde_json::{json, Value};

use super::*;

const BORROW_FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/mock-acp-borrow.mjs"
);
const UNCOMMITTED: &str = "the lead's uncommitted edit\n";

struct Setup {
    repo: Repo,
    daemon: DaemonHandle,
    agent: String,
    log: PathBuf,
    db: PathBuf,
    lead: String,
    worktree: String,
}

/// A `lead` task idle in its own worktree, with an uncommitted `lead.txt`.
async fn lead_in_a_worktree() -> Setup {
    let repo = factory_repo("name: placeholder\n").await;
    let log = repo.dir.path().join("sessions.log");
    let agent = format!("node {BORROW_FIXTURE} {}", log.display());
    std::fs::write(
        repo.work.join(".warpforge/workflows/test.yaml"),
        format!("name: Flow\nreview:\n  reviewers:\n    - agent: {agent}\n"),
    )
    .unwrap();
    let db = repo.dir.path().join("warpforge.db");
    let daemon = Daemon::spawn(repo.projects.clone(), Store::open_at(&db).ok());
    let created = rpc(
        &daemon,
        "task.create",
        json!({ "project": "demo", "prompt": "READONLY", "agent": agent, "tags": ["lead"],
                "worktree": true }),
    )
    .await;
    let lead = created["taskId"].as_str().unwrap().to_string();
    let task = wait_task(&daemon, &lead, "the lead's first turn", |t| {
        t.status == TaskStatus::Waiting && t.worktree.is_some()
    })
    .await;
    let worktree = task.worktree.unwrap();
    std::fs::write(Path::new(&worktree).join("lead.txt"), UNCOMMITTED).unwrap();
    Setup {
        repo,
        daemon,
        agent,
        log,
        db,
        lead,
        worktree,
    }
}

async fn wait_task(
    daemon: &DaemonHandle,
    id: &str,
    what: &str,
    pred: impl Fn(&Task) -> bool,
) -> Task {
    timeout(Duration::from_secs(20), async {
        loop {
            if let Some(task) = find_task(daemon, id).await.filter(|t| pred(t)) {
                break task;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for: {what}"))
}

async fn try_rpc(daemon: &DaemonHandle, method: &str, params: Value) -> Result<Value, String> {
    let method = serde_json::from_value(json!({ "method": method, "params": params })).unwrap();
    crate::daemon::server::dispatch_detached(daemon, method)
        .await
        .map_err(|e| e.message)
}

impl Setup {
    /// What `spawn_agent` sends.
    async fn sub_agent(&self, prompt: &str) -> String {
        let params = json!({ "project": "demo", "prompt": prompt, "agent": self.agent,
                             "tags": ["orchestrator", "subagent"], "worktree": false,
                             "parent_task_id": self.lead });
        let created = rpc(&self.daemon, "task.create", params).await;
        created["taskId"].as_str().unwrap().to_string()
    }

    /// What a local `spawn_workflow` sends.
    fn workflow_params(&self) -> Value {
        json!({ "project": "demo", "prompt": "Ship it", "agent": self.agent, "workflow": "test",
                "tags": ["orchestrator", "workflow-subagent"], "worktree": false,
                "parent_task_id": self.lead })
    }

    /// Every prompt but the lead's own inbox reminders.
    fn prompts(&self) -> Vec<Value> {
        std::fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|prompt| !prompt["text"].as_str().unwrap().starts_with("[System]"))
            .collect()
    }

    fn worktree_dirs(&self) -> usize {
        std::fs::read_dir(self.repo.work.join(".warpforge/worktrees"))
            .unwrap()
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .count()
    }

    async fn restart(&mut self) {
        self.daemon.shutdown().await;
        self.daemon = Daemon::spawn(self.repo.projects.clone(), Store::open_at(&self.db).ok());
    }

    /// Removal is detached, so give a wrong one time to happen.
    async fn assert_worktree_kept(&self) {
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(
            std::fs::read_to_string(Path::new(&self.worktree).join("lead.txt")).unwrap(),
            UNCOMMITTED
        );
        let lead = find_task(&self.daemon, &self.lead).await.unwrap();
        assert_eq!(lead.worktree.as_deref(), Some(self.worktree.as_str()));
    }
}

fn assert_ran_in(prompt: &Value, worktree: &str) {
    assert_eq!(prompt["cwd"], worktree);
    assert!(same_dir(prompt["process"].as_str().unwrap(), worktree));
    assert_eq!(prompt["lead"], UNCOMMITTED, "sees the uncommitted edit");
    assert_eq!(
        prompt["mode"], "single",
        "delegated work is never a lead: {prompt}"
    );
}

fn same_dir(a: &str, b: &str) -> bool {
    crate::daemon::worktree::same_path(Path::new(a), Path::new(b))
}

#[tokio::test]
async fn a_sub_agent_shares_the_leads_worktree_across_a_restart_and_never_removes_it() {
    let mut s = lead_in_a_worktree().await;
    let child = s.sub_agent("write the docs").await;
    let done = |t: &Task| t.status == TaskStatus::Waiting;
    let task = wait_task(&s.daemon, &child, "the sub-agent", done).await;
    assert_eq!(task.worktree.as_deref(), Some(s.worktree.as_str()));
    assert!(task.borrows_worktree());
    assert_ran_in(s.prompts().last().unwrap(), &s.worktree);
    assert_eq!(s.worktree_dirs(), 1, "no extra worktree");
    assert!(!s.repo.work.join("child.txt").exists());
    let lead = find_task(&s.daemon, &s.lead).await.unwrap();
    assert_eq!(
        (lead.files_changed, task.files_changed),
        (1, 1),
        "the lead records the child's change"
    );

    s.restart().await;
    let sent = s.prompts().len();
    s.daemon
        .session_prompt(&child, "one more thing", vec![])
        .await
        .unwrap();
    timeout(Duration::from_secs(20), async {
        while s.prompts().len() == sent {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("the resumed sub-agent gets the message");
    assert_ran_in(s.prompts().last().unwrap(), &s.worktree);
    wait_task(&s.daemon, &child, "the resumed turn", done).await;

    let listed = rpc(
        &s.daemon,
        "task.listWorktrees",
        json!({ "project": "demo" }),
    )
    .await;
    let listed = listed["worktrees"].as_array().unwrap().clone();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["taskId"], s.lead, "the restart kept one owner");
    let archive = json!({ "task_id": child, "remove_worktree": true });
    let refused = try_rpc(&s.daemon, "task.archive", archive).await;
    assert!(refused.unwrap_err().contains("archive that task"));
    let merge = json!({ "task_id": child, "remove_worktree": true });
    assert!(try_rpc(&s.daemon, "task.mergeWorktree", merge)
        .await
        .is_err());
    s.daemon
        .send(Command::DiscardWorktree {
            task_id: child.clone(),
        })
        .await;
    s.daemon.delete_task(&child).await.unwrap();
    s.assert_worktree_kept().await;
    s.daemon.shutdown().await;
}

#[tokio::test]
async fn a_local_pipeline_runs_every_stage_and_follow_up_in_the_leads_worktree() {
    let mut s = lead_in_a_worktree().await;
    let mut extra = s.workflow_params();
    extra["worktree"] = json!(true);
    let refused = try_rpc(&s.daemon, "task.create", extra).await.unwrap_err();
    assert!(refused.contains("runs there too"), "{refused}");

    let before = s.prompts().len();
    let created = rpc(&s.daemon, "task.create", s.workflow_params()).await;
    let run = created["taskId"].as_str().unwrap().to_string();
    wait_task(&s.daemon, &run, "the pipeline", |t| {
        t.workflow_run
            .as_ref()
            .is_some_and(|w| w.stage == wire::WorkflowStage::Done)
    })
    .await;
    let stages = s.prompts().split_off(before);
    let reviews = stages.iter().filter(|p| p["review"] == true).count();
    assert_eq!(
        (stages.len(), reviews),
        (4, 2),
        "implement, review, fix, review"
    );
    for stage in &stages {
        assert_ran_in(stage, &s.worktree);
    }
    assert_eq!(
        stages[1]["diffSeen"], true,
        "the review reads that checkout"
    );
    assert_eq!(s.worktree_dirs(), 1, "no extra worktree");
    assert!(!s.repo.work.join("child.txt").exists());

    s.restart().await;
    let sent = s.prompts().len();
    s.daemon
        .session_prompt(&run, "cover the empty case", vec![])
        .await
        .unwrap();
    wait_task(&s.daemon, &run, "the follow-up", |t| {
        t.session_id.is_some() && t.status == TaskStatus::Waiting
    })
    .await;
    let follow_up = s.prompts()[sent].clone();
    assert_ran_in(&follow_up, &s.worktree);
    let text = follow_up["text"].as_str().unwrap();
    assert!(
        text.contains("worktree of the task that started the run"),
        "{text}"
    );
    assert!(
        text.contains(&format!("warpforge/task/{}", s.lead)),
        "{text}"
    );

    let delegated: Vec<String> = s
        .daemon
        .tasks()
        .await
        .into_iter()
        .filter(|t| t.id != s.lead)
        .map(|t| t.id)
        .collect();
    assert_eq!(
        delegated.len(),
        4,
        "the run and its implement, review and fix"
    );
    for id in delegated {
        s.daemon.delete_task(&id).await.unwrap();
    }
    s.assert_worktree_kept().await;
    s.daemon.shutdown().await;
}

#[tokio::test]
async fn the_leads_worktree_is_not_removed_under_a_working_sub_agent_and_leaves_none_behind() {
    let s = lead_in_a_worktree().await;
    let child = s.sub_agent("HANG").await;
    timeout(Duration::from_secs(20), async {
        while s
            .prompts()
            .last()
            .is_none_or(|p| p["text"].as_str().is_none_or(|t| !t.contains("HANG")))
        {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("the sub-agent is mid-turn");
    let archive = json!({ "task_id": s.lead, "remove_worktree": true });
    let refused = try_rpc(&s.daemon, "task.archive", archive).await;
    assert!(refused.unwrap_err().contains("finish its turn"));
    let merge = json!({ "task_id": s.lead, "remove_worktree": true });
    let refused = try_rpc(&s.daemon, "task.mergeWorktree", merge).await;
    assert!(refused.unwrap_err().contains("finish its turn"));

    s.daemon.set_task_status(&s.lead, TaskStatus::Done).await;
    let bulk = timeout(Duration::from_secs(20), async {
        loop {
            let bulk = s.daemon.delete_settled_tasks(None, None).await;
            if bulk.deleted + bulk.kept > 0 {
                break bulk;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("the lead is stored as done");
    assert_eq!((bulk.deleted, bulk.kept), (0, 1));
    s.assert_worktree_kept().await;

    s.daemon.delete_task(&s.lead).await.unwrap();
    let stopped = find_task(&s.daemon, &child).await.unwrap();
    assert_eq!(stopped.status, TaskStatus::Interrupted);
    crate::daemon::worktree::wait_for_cleanup(&s.repo.work, Path::new(&s.worktree), &s.lead).await;

    let sent = s.prompts().len();
    let refused = s.daemon.session_prompt(&child, "go on", vec![]).await;
    assert!(refused.unwrap_err().contains("is gone"));
    assert_eq!(
        s.prompts().len(),
        sent,
        "nothing runs in the project folder"
    );
    s.daemon.shutdown().await;
}

/// Only what a lead of the same project delegates borrows; a Factory run with
/// a pull request keeps its own worktree.
#[tokio::test]
async fn nothing_but_the_leads_own_delegation_gets_its_worktree() {
    let s = lead_in_a_worktree().await;
    let child = s.sub_agent("first").await;
    let done = |t: &Task| t.status == TaskStatus::Waiting;
    wait_task(&s.daemon, &child, "the sub-agent", done).await;
    let base = json!({ "project": "demo", "prompt": "p", "agent": s.agent });
    let cases = [
        json!({ "tags": [], "parent_task_id": s.lead }),
        json!({ "tags": ["subagent"], "parent_task_id": child }),
        json!({ "tags": ["subagent"], "parent_task_id": "t_unknown" }),
        json!({ "tags": ["subagent"], "parent_task_id": s.lead, "project": "other" }),
    ];
    for case in cases {
        let mut params = base.clone();
        params
            .as_object_mut()
            .unwrap()
            .extend(case.as_object().unwrap().clone());
        let created = rpc(&s.daemon, "task.create", params).await;
        let task = find_task(&s.daemon, created["taskId"].as_str().unwrap()).await;
        assert_eq!(task.unwrap().worktree, None, "{case}");
    }

    let _opened = fake_opener(&s.daemon).await;
    settings(&s.daemon, running_with(&s.agent)).await;
    let mut params = s.workflow_params();
    params["factory"] = json!({ "deliver": true, "runLocation": "worktree" });
    let created = rpc(&s.daemon, "task.create", params).await;
    let factory = created["taskId"].as_str().unwrap();
    let task = wait_task(&s.daemon, factory, "the Factory's worktree", |t| {
        t.worktree.is_some()
    })
    .await;
    assert!(!task.borrows_worktree());
    assert_ne!(task.worktree.as_deref(), Some(s.worktree.as_str()));
    s.daemon.shutdown().await;
}

/// The advisor of a lead in a worktree reads that worktree, stays out of the
/// lead's agents, and leaves delegation and the project folder alone.
#[tokio::test]
async fn an_advisor_reads_the_leads_worktree_and_is_not_one_of_its_agents() {
    let mut s = lead_in_a_worktree().await;
    let opening = s.prompts()[0]["text"].as_str().unwrap().to_string();
    assert!(!opening.contains("This task has an advisor"), "{opening}");
    let ask = |task: &str| json!({ "task_id": task, "question": "Is this safe?" });
    let reply = try_rpc(&s.daemon, "advisor.ask", ask(&s.lead))
        .await
        .unwrap();
    assert_eq!(reply["status"], "answered", "{reply}");
    assert_eq!(reply["agent"], s.agent, "the lead's own agent by default");
    let asked = s.prompts().last().unwrap().clone();
    assert_eq!(asked["cwd"], s.worktree);
    assert_eq!(asked["lead"], UNCOMMITTED);
    assert_eq!(asked["mode"], "advisor");

    let lead = find_task(&s.daemon, &s.lead).await.unwrap();
    let advisor = lead.advisor.unwrap().task_id.unwrap();
    let record = find_task(&s.daemon, &advisor).await.unwrap();
    assert_eq!(record.worktree, None);
    let owned = json!({ "parent_task_id": s.lead });
    let listed = rpc(&s.daemon, "orchestrator.listAgents", owned).await;
    assert_eq!(listed["agents"], json!([]));

    s.restart().await;
    let child = s.sub_agent("write the docs").await;
    let done = |t: &Task| t.status == TaskStatus::Waiting;
    let task = wait_task(&s.daemon, &child, "the sub-agent", done).await;
    assert_eq!(task.worktree.as_deref(), Some(s.worktree.as_str()));
    for worker in [&child, &advisor] {
        let refused = try_rpc(&s.daemon, "advisor.ask", ask(worker))
            .await
            .unwrap();
        assert_eq!(refused["status"], "refused", "{refused}");
    }

    s.daemon
        .set_task_status(&advisor, TaskStatus::Running)
        .await;
    let archive = json!({ "task_id": s.lead, "remove_worktree": true });
    let refused = try_rpc(&s.daemon, "task.archive", archive).await;
    assert!(refused.unwrap_err().contains("finish its turn"));
    let (tx, rx) = tokio::sync::oneshot::channel();
    s.daemon
        .send(Command::Runner(RunnerCommand::FolderReserve {
            project: "demo".into(),
            reply: tx,
        }))
        .await;
    rx.await
        .unwrap()
        .expect("the advisor is not in the project folder");
    s.daemon
        .set_task_status(&advisor, TaskStatus::Waiting)
        .await;
    let reply = try_rpc(&s.daemon, "advisor.ask", ask(&s.lead)).await;
    assert_eq!(
        reply.unwrap()["status"],
        "answered",
        "while the folder switches"
    );
    s.daemon.delete_task(&advisor).await.unwrap();
    s.assert_worktree_kept().await;
    s.daemon.shutdown().await;
}
