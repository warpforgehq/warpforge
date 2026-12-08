//! Owner-authorized delivery for an existing external Factory task.

use serde_json::Value;
use warpforge_protocol as wire;

use super::external::allowed;
use super::now_secs;
use crate::daemon::actor::Daemon;
use crate::daemon::runtime::{store_read, Ask};
use crate::daemon::workflow::{RunState, Verdict};
use crate::external_mcp::config::Config;

impl Daemon {
    /// Whether pull requests that are open or being opened fill the limit.
    fn runner_open_pr_limit_reached(&self, project: &str) -> bool {
        let open = self
            .runner
            .entries
            .values()
            .filter(|entry| entry.project == project)
            .filter(|entry| {
                matches!(
                    entry.state,
                    wire::RunnerEntryState::Delivered | wire::RunnerEntryState::Delivering
                )
            })
            .count() as u32;
        let limit = self.runner.settings.get(project).map_or_else(
            || wire::RunnerSettings::defaults(project).max_open_prs,
            |settings| settings.max_open_prs,
        );
        open >= limit
    }

    pub(super) async fn runner_external_authorize_delivery(
        &mut self,
        config: &Config,
        task_id: &str,
    ) -> Result<Value, String> {
        let owned_id = task_id.to_string();
        let (mut operation, stored_run) = store_read(self.store.clone(), move |store| {
            anyhow::Ok((
                store.external_task(&owned_id)?,
                store.latest_item_run_of_task(&owned_id)?,
            ))
        })
        .await
        .ok_or("Factory database unavailable")?
        .map_err(|_| "could not read task")?;
        let mut operation = operation
            .take()
            .filter(|op| allowed(config, op))
            .ok_or("external task not found")?;

        let entry = self.runner.entries.get(task_id).cloned();
        let existing_run = entry
            .as_ref()
            .and_then(|entry| entry.run_id.as_deref())
            .and_then(|run_id| self.runner.runs.get(run_id).cloned());
        let mut run = existing_run.or(stored_run);

        if entry.as_ref().is_some_and(|entry| {
            matches!(
                entry.state,
                wire::RunnerEntryState::Delivering | wire::RunnerEntryState::Delivered
            )
        }) || run.as_ref().is_some_and(|run| {
            matches!(
                run.outcome,
                wire::ItemRunOutcome::Delivering
                    | wire::ItemRunOutcome::Delivered
                    | wire::ItemRunOutcome::Merged
                    | wire::ItemRunOutcome::Rejected
                    | wire::ItemRunOutcome::DeliveryFailed
                    | wire::ItemRunOutcome::NoChanges
            )
        }) {
            return Ok(self.external_status(task_id, &operation, run.as_ref(), None));
        }

        let completed = entry.is_none();
        let workflow = self.workflow_runs.get(task_id).cloned();
        let mut completed_entry = None;
        let mut completed_job = None;
        if completed {
            let completed_run = run
                .as_ref()
                .filter(|run| run.outcome == wire::ItemRunOutcome::Completed)
                .ok_or("the workflow did not complete successfully")?;
            let workflow = workflow
                .as_ref()
                .filter(|workflow| {
                    workflow.state == RunState::Done
                        && workflow.last_verdict == Some(Verdict::Approve)
                        && workflow.open_findings.is_empty()
                        && workflow.reviewed_digest.is_some()
                })
                .ok_or("the completed workflow has unresolved findings or no review snapshot")?;
            let digest = workflow.reviewed_digest.as_deref().unwrap();
            let current = self.runner_review_digest(task_id).await?;
            if current != digest {
                return Err("reviewed content changed after approval".into());
            }
            if operation.authorize_draft && completed_run.deliver {
                return Err("the completed workflow has already been authorized".into());
            }
            let completed_run = run.as_mut().unwrap();
            let mut entry = wire::RunnerEntry {
                task_id: task_id.to_string(),
                item_id: (!completed_run.item_id.is_empty()).then(|| completed_run.item_id.clone()),
                project: operation.project.clone(),
                number: completed_run.item_number,
                title: completed_run.item_title.clone(),
                priority: String::new(),
                position: 0,
                enqueued_at: completed_run.enqueued_at,
                state: wire::RunnerEntryState::Delivering,
                workflow: Some(completed_run.workflow.clone()),
                agent: Some(completed_run.agent.clone()),
                model: completed_run.model.clone(),
                run_location: wire::EntryRunLocation::Worktree,
                deliver: true,
                config_overrides: Default::default(),
                include_runtime_context: false,
                attachments: Vec::new(),
                resolved_location: Some(wire::RunLocation::Worktree),
                run_id: Some(completed_run.id.clone()),
                pr_url: None,
                pr_number: None,
                wait: None,
                updated_at: now_secs(),
            };
            let task = self
                .tasks
                .get(task_id)
                .ok_or("the completed task is no longer available")?;
            if task.worktree.is_none() {
                return Err("the completed task has no preserved worktree".into());
            }
            // This delivery never passed the dispatch gate, so the open pull
            // request limit is applied here.
            if self.runner_open_pr_limit_reached(&operation.project) {
                return Err("the Factory open draft PR limit has been reached".into());
            }
            completed_run.deliver = true;
            completed_run.outcome = wire::ItemRunOutcome::Delivering;
            completed_run.finished_at.get_or_insert(now_secs());
            let job = self.runner_delivery_job(task_id, &entry, Some(workflow))?;
            completed_entry = Some(entry.clone());
            completed_job = Some((
                entry.task_id.clone(),
                completed_run.id.clone(),
                workflow.all_children().into_iter().collect::<Vec<_>>(),
                job,
            ));
            entry.updated_at = now_secs();
        } else if let Some(entry) = entry.as_ref() {
            if !matches!(
                entry.state,
                wire::RunnerEntryState::Queued | wire::RunnerEntryState::Running
            ) {
                return Err("the task is not eligible for delivery authorization".into());
            }
        } else {
            return Err("the external task is not eligible for delivery authorization".into());
        }

        operation.authorize_draft = true;
        self.persist
            .ask(Ask::ExternalDeliveryAuthorization(Box::new(
                operation.clone(),
            )))
            .await
            .map_err(|_| "failed to persist delivery authorization")?;

        if let Some(mut entry) = entry {
            if matches!(
                entry.state,
                wire::RunnerEntryState::Queued | wire::RunnerEntryState::Running
            ) {
                entry.deliver = true;
                self.runner_put_entry(entry.clone());
                if let Some(run) = self
                    .runner
                    .runs
                    .get(&entry.run_id.clone().unwrap_or_default())
                    .cloned()
                {
                    let mut run = run;
                    run.deliver = true;
                    self.runner_put_run(run, false);
                }
            }
        }
        if let Some(entry) = completed_entry {
            let (wrap_task, run_id, children, job) = completed_job.unwrap();
            let run = run.unwrap();
            self.runner_put_entry(entry.clone());
            self.runner_put_run(run.clone(), false);
            self.runner_spawn_wrapup(wrap_task, run_id, children, Some(job));
        }
        self.runner_emit(&operation.project);
        Ok(self.external_status(task_id, &operation, None, None))
    }
}
