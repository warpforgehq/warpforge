//! Thin MCP mapping to native Factory tasks. Execution, queueing, worktrees,
//! workflow stages and cancellation remain in the native Runner.

use serde_json::{json, Value};
use warpforge_protocol as wire;

use super::external_wait;
use super::NewFactoryTask;
use crate::daemon::actor::{Daemon, Event};
use crate::daemon::runner::brief_body;
use crate::daemon::runtime::{store_read, Ask};
use crate::daemon::workflow::WorkflowOutcome;
use crate::external_mcp::{
    config::{self, Config},
    tasks::{CreateTask, Operation, WorkflowResponse, WorkflowResponseAction, TAG},
};

impl Daemon {
    pub(super) fn runner_external_task(&self, id: &str) -> bool {
        self.tasks
            .get(id)
            .is_some_and(|task| task.tags.iter().any(|tag| tag == TAG))
    }

    pub(super) async fn runner_external_create(
        &mut self,
        config: &Config,
        request: CreateTask,
    ) -> Result<Value, String> {
        request.validate(config)?;
        let fingerprint = request
            .fingerprint()
            .map_err(|_| "invalid task arguments")?;
        let key = request.operation_key.clone();
        if let Some(existing) = store_read(self.store.clone(), move |store| {
            store.external_operation(&key)
        })
        .await
        .ok_or("Factory database unavailable")?
        .map_err(|_| "could not read operation identity")?
        {
            if existing.fingerprint != fingerprint || !allowed(config, &existing) {
                return Err("this operation key is already bound to different parameters".into());
            }
            return Ok(json!({ "task_id": existing.task_id, "replayed": true }));
        }
        let project_path = self
            .project_path(&config.project)
            .ok_or("register the configured project in Warpforge")?;
        if std::path::Path::new(&project_path) != config.project_path {
            return Err("registered project path differs from the approved canonical path".into());
        }
        let remote = tokio::process::Command::new("git")
            .arg("-C")
            .arg(&project_path)
            .args(["remote", "get-url", "origin"])
            .output()
            .await
            .map_err(|_| "could not inspect the registered project's origin")?;
        if !remote.status.success()
            || !config::github_remote_matches(
                String::from_utf8_lossy(&remote.stdout).trim(),
                &config.repository,
            )
        {
            return Err(
                "registered project's origin does not match the approved repository".into(),
            );
        }

        self.runner_external_selection(config, &request)?;

        // A linked task is the native Factory enqueue of that item: same
        // eligibility rules, same brief, same task and entry builder.
        let item = match request.backlog_item_id.as_deref() {
            Some(item_id) => Some(self.runner_external_item(config, item_id)?),
            None => None,
        };

        let operation = Operation {
            key: request.operation_key.clone(),
            fingerprint,
            task_id: String::new(),
            repository: config.repository.clone(),
            project: config.project.clone(),
            project_path: config.project_path.clone(),
            base: request.base.clone(),
            authorize_draft: request.authorize_draft,
        };
        let (title, prompt) = match item.as_ref() {
            Some(item) => (None, brief_body(item)),
            None => (Some(request.title), request.instructions),
        };
        let (task, entry) = self.runner_build_task(
            NewFactoryTask {
                project: config.project.clone(),
                title,
                prompt,
                agent: Some(request.implementer),
                model: request.model,
                workflow: Some(request.workflow),
                item_id: item.as_ref().map(|item| item.id.clone()),
                run_location: wire::EntryRunLocation::Worktree,
                deliver: request.authorize_draft,
                tags: vec![TAG.into()],
                ..Default::default()
            },
            item.as_ref(),
        )?;
        let task_id = task.id.clone();
        let mut operation = operation;
        operation.task_id = task_id.clone();
        self.persist
            .ask(Ask::ExternalTask {
                operation: Box::new(operation),
                task: Box::new(task.clone()),
                entry: Box::new(entry.clone()),
            })
            .await
            .map_err(|_| "failed to persist the Factory task and operation key")?;
        self.tasks.insert(task_id.clone(), task.clone());
        self.emit(Event::TaskCreated(task));
        self.runner_put_entry(entry);
        self.runner.checkout_blocks.remove(&config.project);
        self.runner_dispatch(&config.project).await;
        self.runner_emit(&config.project);
        Ok(json!({ "task_id": task_id, "replayed": false }))
    }

    /// Refuse a workflow, agent or model the native Factory would otherwise
    /// replace without telling the caller: it loads the project's workflow,
    /// and checks that it runs the requested agents, that they are enabled,
    /// and that the model is one the lead agent offers.
    fn runner_external_selection(
        &self,
        config: &Config,
        request: &CreateTask,
    ) -> Result<(), String> {
        let id = &request.workflow;
        let spec = crate::workflow_config::load_workflow(&config.project_path, id)
            .ok_or_else(|| format!("workflow `{id}` does not exist in the approved project"))?
            .spec
            .map_err(|error| format!("workflow `{id}` is invalid: {error}"))?;
        request.check_workflow(&spec)?;
        for agent in crate::daemon::runner::pipeline_agents(&spec, &request.implementer) {
            if !self
                .configured_agents
                .iter()
                .any(|a| a.enabled && (a.id == agent || a.display_name == agent))
            {
                return Err(format!("agent {agent} is not enabled in Warpforge"));
            }
        }
        if let Some(model) = request.model.as_deref() {
            let agents = &self.configured_agents;
            if !crate::daemon::acp::model_fits(agents, &request.implementer, model) {
                let offered = crate::daemon::acp::model_options(agents, &request.implementer);
                return Err(format!(
                    "model `{model}` is not offered by agent {}; offered: {}",
                    request.implementer,
                    offered.join(", ")
                ));
            }
        }
        Ok(())
    }

    /// The approved project's backlog item `item_id`, if the Factory may run it.
    /// An id from another project reads as absent. Besides the native rules
    /// (no Factory task yet, not closed), an item that is `in_progress` or
    /// `waiting` is refused: the native lifecycle has already started it, or
    /// its pull request awaits review, and a second run would duplicate it.
    /// Set it back to `todo` to run it again on purpose.
    fn runner_external_item(
        &self,
        config: &Config,
        item_id: &str,
    ) -> Result<wire::BacklogItem, String> {
        let item = self
            .runner_read_item(&config.project, item_id)
            .map_err(|_| "could not read backlog item")?
            .filter(|item| item.project == config.project)
            .ok_or("backlog item not found")?;
        match self.runner_item_blocker(&item) {
            Some(wire::SkipReason::AlreadyInFactory { .. }) => {
                return Err("this backlog item already has a Factory task".into())
            }
            Some(wire::SkipReason::Closed { status }) => {
                return Err(format!("this backlog item is already {status}"))
            }
            Some(_) => return Err("this backlog item cannot be queued".into()),
            None => {}
        }
        if matches!(item.status.as_str(), "in_progress" | "waiting") {
            return Err(format!(
                "this backlog item is {}; set it to todo before running it again",
                item.status
            ));
        }
        Ok(item)
    }

    pub(super) async fn runner_external_list(&mut self, config: &Config) -> Result<Value, String> {
        let project = config.project.clone();
        let operations = store_read(self.store.clone(), move |store| {
            store.external_tasks(&project)
        })
        .await
        .ok_or("Factory database unavailable")?
        .map_err(|_| "could not list external tasks")?;
        let summaries = store_read(self.store.clone(), move |store| {
            operations
                .into_iter()
                .map(|operation| {
                    let run = store.latest_item_run_of_task(&operation.task_id)?;
                    Ok((operation, run))
                })
                .collect::<anyhow::Result<Vec<_>>>()
        })
        .await
        .ok_or("Factory database unavailable")?
        .map_err(|_| "could not read task delivery status")?;
        let tasks: Vec<_> = summaries
            .iter()
            .filter(|(op, _)| allowed(config, op))
            .map(|(op, run)| self.external_status(&op.task_id, op, run.as_ref(), None))
            .collect();
        Ok(json!({ "tasks": tasks }))
    }

    pub(super) async fn runner_external_get(
        &mut self,
        config: &Config,
        id: &str,
    ) -> Result<Value, String> {
        let owned_id = id.to_owned();
        let (operation, stored_run, last_activity) = store_read(self.store.clone(), move |store| {
            anyhow::Ok((
                store.external_task(&owned_id)?,
                store.latest_item_run_of_task(&owned_id)?,
                store.load_last_workflow_activity(&owned_id)?,
            ))
        })
        .await
        .ok_or("Factory database unavailable")?
        .map_err(|_| "could not read task")?;
        let operation = operation
            .filter(|op| allowed(config, op))
            .ok_or("external task not found")?;
        let mut status = self.external_status(id, &operation, stored_run.as_ref(), last_activity);
        if status["status"].is_null() {
            status["status"] = json!("cancelled_or_removed");
        }
        status["sessions"] = Value::Array(self.external_sessions(id).await);
        Ok(status)
    }

    pub(super) fn external_status(
        &self,
        id: &str,
        operation: &Operation,
        stored_run: Option<&wire::ItemRun>,
        last_activity: Option<(u64, wire::WorkflowEventKind, String)>,
    ) -> Value {
        let task = self.tasks.get(id);
        let entry = self.runner.entries.get(id);
        let workflow = self.workflow_runs.get(id);
        let project_wait = entry
            .filter(|entry| entry.state == wire::RunnerEntryState::Queued)
            .and_then(|_| self.runner.holds.get(&operation.project));
        let wait = entry.and_then(|entry| entry.wait.as_ref()).or(project_wait);
        let blocked_reason = wait.map(external_wait::blocked_reason);
        let run = entry
            .and_then(|entry| entry.run_id.as_ref())
            .and_then(|id| self.runner.runs.get(id))
            .or(stored_run);
        let stage = match entry.map(|entry| entry.state) {
            Some(wire::RunnerEntryState::Queued) => Some("queued"),
            Some(wire::RunnerEntryState::Delivering) => Some("delivery"),
            Some(wire::RunnerEntryState::Running) => None,
            Some(wire::RunnerEntryState::Delivered) => Some("delivered"),
            None => None,
        }
        .map(|stage| json!(stage))
        .unwrap_or_else(|| {
            workflow
                .map(|run| json!(run.wire_info().stage))
                .unwrap_or(Value::Null)
        });
        let deliver = entry
            .map(|entry| entry.deliver)
            .or_else(|| run.map(|run| run.deliver))
            .unwrap_or(operation.authorize_draft);
        let delivery_status = match run.map(|run| run.outcome) {
            Some(wire::ItemRunOutcome::Delivering) => "delivering",
            Some(wire::ItemRunOutcome::Delivered) => "delivered",
            Some(wire::ItemRunOutcome::DeliveryFailed) => "failed",
            Some(wire::ItemRunOutcome::NoChanges) => "no_changes",
            Some(wire::ItemRunOutcome::Merged) => "merged",
            Some(wire::ItemRunOutcome::Rejected) => "closed",
            Some(wire::ItemRunOutcome::Completed) => "not_requested",
            Some(wire::ItemRunOutcome::Running) => "running",
            Some(wire::ItemRunOutcome::LimitHit) => "review_limit_reached",
            Some(wire::ItemRunOutcome::Stopped) => "stopped",
            Some(wire::ItemRunOutcome::Failed) => "failed",
            Some(wire::ItemRunOutcome::TaskDeleted) => "task_deleted",
            None if entry
                .is_some_and(|entry| entry.state == wire::RunnerEntryState::Delivering) =>
            {
                "delivering"
            }
            None if entry.is_some_and(|entry| entry.state == wire::RunnerEntryState::Delivered) => {
                "delivered"
            }
            None if entry.is_some_and(|entry| entry.state == wire::RunnerEntryState::Running) => {
                "running"
            }
            None if deliver => "queued",
            None => "not_requested",
        };
        let expected_pr_prefix = format!("https://github.com/{}/pull/", operation.repository);
        let draft_pr_url = run
            .and_then(|run| run.pr_url.as_deref())
            .or_else(|| entry.and_then(|entry| entry.pr_url.as_deref()))
            .filter(|url| {
                url.strip_prefix(&expected_pr_prefix).is_some_and(|number| {
                    !number.is_empty() && number.bytes().all(|c| c.is_ascii_digit())
                })
            });
        let workflow_info = workflow.map(|run| run.wire_info());
        let waiting = workflow_info
            .as_ref()
            .and_then(|info| info.waiting.as_ref());
        let pending_owner_decision = waiting.and_then(|waiting| match waiting.kind {
            wire::WorkflowWaitKind::Question => Some("reply"),
            wire::WorkflowWaitKind::Limit => Some("decide"),
            wire::WorkflowWaitKind::Paused => None,
        });
        let decision_options: Vec<&str> = waiting
            .map(|waiting| match waiting.kind {
                wire::WorkflowWaitKind::Limit => vec!["extend", "finish", "stop"],
                wire::WorkflowWaitKind::Question => vec!["reply"],
                wire::WorkflowWaitKind::Paused => vec![],
            })
            .unwrap_or_default();
        json!({
            "task_id": id,
            "backlog_item_id": task.and_then(|task| task.backlog_item_id.as_deref()),
            "workflow": task.and_then(|task| task.tags.iter()
                .find_map(|tag| tag.strip_prefix("workflow:"))),
            "agent": task.map(|task| task.agent.as_str()),
            "model": task.and_then(|task| task.model.as_deref()),
            "status": task.map(|task| task.status.to_string()),
            "activity": self.external_activity(id),
            "stage": stage,
            "waiting_reason": waiting.and_then(|waiting| waiting.question.as_deref()),
            "pending_owner_decision": pending_owner_decision,
            "available_native_decision_options": decision_options,
            "native_response_action": waiting.and_then(|waiting| match waiting.kind {
                wire::WorkflowWaitKind::Question => Some("workflow.reply"),
                wire::WorkflowWaitKind::Limit => Some("workflow.decide"),
                wire::WorkflowWaitKind::Paused => None,
            }),
            "barrier_id": waiting.and_then(|waiting| waiting.barrier_id.as_deref()),
            "last_meaningful_activity": last_activity.map(|(at, event, title)| json!({
                "at": at,
                "event": event,
                "title": title,
            })),
            "review": workflow.and_then(|run| run.last_verdict.as_ref())
                .and_then(|verdict| serde_json::to_value(verdict).ok()),
            "rounds": workflow.map(|run| run.round),
            "fix_rounds": workflow.map(|run| run.history.iter()
                .filter(|stage| stage.kind == crate::daemon::workflow::StageKind::Fix).count()),
            "blocked": blocked_reason.is_some(),
            "blocked_reason": blocked_reason,
            "outcome": run.map(|run| json!(run.outcome)),
            "delivery_authorized": operation.authorize_draft,
            "deliver": deliver,
            "delivery_status": delivery_status,
            "draft_pr_number": run.and_then(|run| run.pr_number)
                .or_else(|| entry.and_then(|entry| entry.pr_number)),
            "draft_pr_url": draft_pr_url
        })
    }

    pub(super) async fn runner_external_workflow_response(
        &mut self,
        config: &Config,
        request: WorkflowResponse,
    ) -> Result<Value, String> {
        request.validate()?;
        self.external_authorized(config, &request.task_id).await?;
        match request.action {
            WorkflowResponseAction::Reply => {
                self.workflow_reply(
                    &request.task_id,
                    request.message.expect("validated reply message"),
                    Some(request.barrier_id.clone()),
                )
                .await?;
            }
            WorkflowResponseAction::Decide => {
                self.workflow_decide(
                    &request.task_id,
                    request.decision.expect("validated decision"),
                    request.rounds,
                    request.note,
                    Some(request.barrier_id.clone()),
                )
                .await?;
            }
        }
        Ok(json!({"task_id": request.task_id, "applied": true}))
    }

    pub(super) async fn runner_external_cancel(
        &mut self,
        config: &Config,
        id: &str,
    ) -> Result<Value, String> {
        let operation = self.external_operation_for_task(id).await?;
        if !allowed(config, &operation) {
            return Err("external task not found".into());
        }
        match self.runner.entries.get(id).cloned() {
            Some(entry) if entry.state == wire::RunnerEntryState::Queued => {
                self.runner_dequeue(&operation.project, id)?;
            }
            Some(entry) if entry.state == wire::RunnerEntryState::Running => {
                self.workflow_finalize(id, WorkflowOutcome::Stopped).await?;
            }
            Some(_) => return Err("the task is already terminal".into()),
            None => {}
        }
        self.persist.flush().await;
        Ok(json!({ "task_id": id, "active": false }))
    }

    /// Refuse a task that is not this integration's, in the approved
    /// repository and project. Every refusal reads the same.
    pub(super) async fn external_authorized(
        &mut self,
        config: &Config,
        id: &str,
    ) -> Result<(), String> {
        let operation = self.external_operation_for_task(id).await?;
        if !allowed(config, &operation) || !self.runner_external_task(id) {
            return Err("external task not found".into());
        }
        Ok(())
    }

    pub(crate) async fn external_operation_for_task(
        &mut self,
        id: &str,
    ) -> Result<Operation, String> {
        let id = id.to_owned();
        store_read(self.store.clone(), move |store| store.external_task(&id))
            .await
            .ok_or("Factory database unavailable")?
            .map_err(|_| "could not read external task authority")?
            .ok_or_else(|| "external task not found".into())
    }
}

pub(super) fn allowed(config: &Config, operation: &Operation) -> bool {
    operation.repository == config.repository
        && operation.project == config.project
        && operation.project_path == config.project_path
}
