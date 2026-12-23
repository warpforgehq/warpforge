use crate::daemon::actor::transcript::Cleanup;
use crate::daemon::actor::PendingSessionStart;
use crate::daemon::actor::ResumeReplayGuard;
use crate::daemon::actor::{Command, Daemon, Event};
use crate::daemon::runtime::{Ask as PersistAsk, Write as PersistWrite};
use crate::daemon::task::TaskStatus;
use crate::daemon::workflow::WorkflowOutcome;

impl Daemon {
    pub(crate) async fn handle_task_command(&mut self, cmd: Command) {
        match cmd {
            Command::CreateTask {
                project,
                kind,
                prompt,
                agent,
                tags,
                include_runtime_context,
                worktree: use_worktree,
                worktree_base,
                parent_task_id,
                attachments,
                default_model,
                config_overrides,
                backlog_item_id,
                origin,
                start,
                advisor,
                smith_id,
                checkout,
                reply,
            } => {
                // Conversation branches tag the source task they were forked
                // from, so the new worktree can inherit its state.
                let branched_from = tags
                    .iter()
                    .find_map(|t| t.strip_prefix("branched-from:"))
                    .map(str::to_string);
                let mut task = self.new_task(&project, &prompt, &agent, tags);
                let switched = checkout.is_some();
                if let Some(start) = checkout {
                    Self::start_on_folder_branch(&mut task, start);
                }
                if kind == warpforge_protocol::TaskKind::Chat {
                    Self::make_chat(&mut task);
                }
                task.write_limit = self.inherited_write_limit(parent_task_id.as_deref());
                task.worktree =
                    self.delegated_worktree(&project, parent_task_id.as_deref(), &task.tags);
                let use_worktree = use_worktree && task.worktree.is_none();
                task.parent_task_id = parent_task_id;
                task.backlog_item_id = backlog_item_id;
                task.origin = origin.clone();
                if let Some(smith) = smith_id.and_then(|id| self.smiths_get(&id)) {
                    task.account_id = smith.account_id.clone();
                    task.smith = Some(crate::daemon::task::TaskSmith::new(&smith.id));
                }
                task.advisor = advisor.map(|pick| warpforge_protocol::TaskAdvisor {
                    agent: pick.agent,
                    model: pick.model,
                    task_id: None,
                    consultations: 0,
                    cost: None,
                    on_request: false,
                });
                // Durable model intent: only an explicit pick counts. The
                // last_model fallback below is a default, not something the
                // user asked this task to run on, so it must not land here.
                task.model = default_model.clone();
                // Resolve the model the session should start with: an explicit
                // UI pick wins; otherwise fall back to the user's last choice
                // for this agent (so orchestrator-spawned sub-agents inherit it
                // without a UI). Update the persisted last-model whenever the
                // user made an explicit pick so the next task defaults to it.
                let resolved_model = default_model.clone().or_else(|| {
                    self.configured_agents
                        .iter()
                        .find(|a| a.id == agent)
                        .and_then(|a| a.last_model.clone())
                });
                if let Some(ref m) = default_model {
                    if let Some(agent_cfg) =
                        self.configured_agents.iter_mut().find(|a| a.id == agent)
                    {
                        if agent_cfg.last_model.as_deref() != Some(m.as_str()) {
                            agent_cfg.last_model = Some(m.clone());
                            self.persist.write(PersistWrite::AgentModels {
                                id: agent_cfg.id.clone(),
                                models: agent_cfg.models.clone(),
                                last_model: agent_cfg.last_model.clone(),
                            });
                            let agents = self.configured_agents.clone();
                            self.emit(Event::AgentsUpdated { agents });
                        }
                    }
                }
                let id = task.id.clone();
                self.tasks.insert(id.clone(), task.clone());
                self.persist(&task);
                self.emit(Event::TaskCreated(task));
                let _ = reply.send(id.clone());

                // A surface-owned task is never retired by hand, so its own
                // creation is when the pile behind that surface gets trimmed.
                if origin.as_deref() == Some(crate::daemon::actor::PR_REVIEW_ORIGIN) {
                    self.sweep_pr_review_tasks();
                }

                if start
                    && self
                        .tasks
                        .get(&id)
                        .is_some_and(|t| t.status != TaskStatus::Blocked)
                {
                    let start = PendingSessionStart {
                        project: project.clone(),
                        agent: agent.clone(),
                        prompt: prompt.clone(),
                        include_runtime_context,
                        attachments,
                        default_model: resolved_model,
                        config_overrides,
                    };
                    // A worktree checkout is git work, so it runs off the loop
                    // and the session starts when it lands. The task is on the
                    // board before then, which is also why a new task no longer
                    // delays every other task's messages (ADR 0002).
                    match use_worktree
                        .then(|| {
                            self.worktree_request(
                                &id,
                                &project,
                                branched_from.as_deref(),
                                worktree_base,
                            )
                        })
                        .flatten()
                    {
                        Some(request) => {
                            self.pending_session_starts.insert(id.clone(), start);
                            let cmd_tx = self.cmd_tx.clone();
                            tokio::spawn(async move {
                                let created = request.run().await;
                                let _ = cmd_tx
                                    .send(Command::WorktreeReady {
                                        task_id: id,
                                        created,
                                    })
                                    .await;
                            });
                        }
                        None if switched => self.start_pending_session(&id, start),
                        None => {
                            if let Some(start) = self.runner_folder_hold_start(&id, start) {
                                self.start_pending_session(&id, start);
                            }
                        }
                    }
                }
            }
            #[cfg(test)]
            Command::TurnOutputConsumerProbe {
                task_id,
                workflow_child,
                reply,
            } => {
                let _ = reply.send(self.turn_output_has_consumer(&task_id, workflow_child));
            }

            Command::ResumeReplayReady {
                task_id,
                mut replay,
            } => {
                // The pending entry is the token: cancelling or deleting the
                // task removes it, so a guard that lands afterwards must not
                // resurrect a cancelled task's session (ADR 0002 invariant 5).
                if let Some(pending) = self.pending_resume.remove(&task_id) {
                    if let Some(guard) = ResumeReplayGuard::from_updates(replay.make_contiguous()) {
                        self.resume_replay.insert(task_id.clone(), guard);
                    }
                    self.start_session(
                        &task_id,
                        &pending.project,
                        &pending.agent,
                        &pending.text,
                        false,
                        Some(pending.session_id),
                        pending.attachments,
                        pending.default_model,
                        std::collections::HashMap::new(),
                    );
                }
            }
            Command::TaskOutputReady {
                task_id,
                success,
                workflow_child,
                initiator,
                output,
            } => {
                // A finished turn's full text was assembled off the loop; now
                // deliver it the way TurnEnded used to.
                // A person chatting into a `reuse_session` automation's task
                // must not close out the scheduled run with their own answer.
                if initiator.feeds_automation() {
                    self.automation_task_finished(&task_id, success, &output);
                }
                if !workflow_child {
                    self.deliver_child_result(&task_id, success, output.clone());
                    self.smith_report_turn(&task_id, success, output).await;
                }
            }

            Command::ReadInbox {
                parent_task_id,
                reply,
            } => {
                let results = self
                    .orchestrator_inbox
                    .remove(&parent_task_id)
                    .unwrap_or_default();
                self.pending_wake.remove(&parent_task_id);
                let _ = reply.send(results);
            }

            Command::CancelTask { id, reply } => {
                let queued = match self.runner_cancel_task(&id) {
                    Ok(done) => done,
                    Err(error) => {
                        let _ = reply.send(Err(error));
                        return;
                    }
                };
                let result = if queued {
                    Ok(())
                } else if self.workflow_is_active(&id) {
                    // Stopping a workflow parent stops the whole pipeline.
                    self.workflow_finalize(&id, WorkflowOutcome::Stopped).await
                } else {
                    let stop_result = match self.drop_session(&id) {
                        Some(handle) => handle.cancel_and_wait().await,
                        None => Ok(()),
                    };
                    // A worktree checkout may still be running for this task;
                    // dropping its token stops it from starting a session the
                    // user just cancelled. Same for a pending resume: its
                    // guard must not start a session the user cancelled.
                    self.pending_session_starts.remove(&id);
                    self.blocked_starts.remove(&id);
                    self.pending_workflow_starts.remove(&id);
                    self.pending_resume.remove(&id);
                    self.resume_replay.remove(&id);
                    self.drop_pending_permissions(&id);
                    // Preserve the pipeline's terminal status unless cancelling
                    // a running follow-up, including one still reconnecting.
                    let finished_workflow = self
                        .workflow_runs
                        .get(&id)
                        .is_some_and(|run| !run.is_active());
                    if let Some(task) = self
                        .tasks
                        .get_mut(&id)
                        .filter(|t| !finished_workflow || t.status == TaskStatus::Running)
                    {
                        task.set_status(TaskStatus::Waiting);
                        let updated = task.clone();
                        self.persist(&updated);
                        self.emit(Event::TaskUpdated(updated));
                    }
                    // Cancelling a stage child mid-run fails that stage.
                    self.workflow_child_gone(&id).await;
                    stop_result
                };
                let _ = reply.send(result);
            }
            Command::ArchiveTask { id } => {
                // Archiving a live workflow parent stops the pipeline first so
                // no orphaned stage sessions keep running behind a Done task.
                if self.workflow_is_active(&id) {
                    let _ = self.workflow_finalize(&id, WorkflowOutcome::Stopped).await;
                }
                // Collect children that reference this task as parent so we
                // can archive them together with the leader. A Factory task
                // keeps its own lifecycle: its queue entry and pull request.
                let child_ids: Vec<String> = self
                    .tasks
                    .values()
                    .filter(|t| t.parent_task_id.as_deref() == Some(&id))
                    .filter(|t| {
                        !t.tags
                            .iter()
                            .any(|tag| tag == crate::daemon::runner::RUNNER_TAG)
                    })
                    .map(|t| t.id.clone())
                    .collect();

                // Archive the leader itself.
                if let Some(task) = self.tasks.get_mut(&id) {
                    task.set_status(TaskStatus::Done);
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
                self.smith_task_settled(&id);

                // Archive every direct child so the whole group moves to history.
                // A child can itself be a live workflow pipeline (spawned via
                // spawn_workflow) — stop it the same way as a directly
                // archived one, or its stage session keeps running and
                // eventually flips this "archived" task back out of Done.
                for cid in child_ids {
                    if self.workflow_is_active(&cid) {
                        let _ = self.workflow_finalize(&cid, WorkflowOutcome::Stopped).await;
                    }
                    if let Some(child) = self.tasks.get_mut(&cid) {
                        child.set_status(TaskStatus::Done);
                        let updated = child.clone();
                        self.persist(&updated);
                        self.emit(Event::TaskUpdated(updated));
                    }
                }
            }
            Command::Cleanup(Cleanup::Candidate { id, reply }) if !self.can_clean_up(&id) => {
                let _ = reply.send(Err("task or its checkout is no longer safe to clear".into()));
            }
            Command::DeleteTask { id, reply }
            | Command::Cleanup(Cleanup::Candidate { id, reply }) => {
                let stop_result = if self.workflow_is_active(&id) {
                    self.workflow_finalize(&id, WorkflowOutcome::Stopped).await
                } else {
                    match self.drop_session(&id) {
                        Some(handle) => handle.cancel_and_wait().await,
                        None => Ok(()),
                    }
                };
                let mut delete_result = stop_result;
                if delete_result.is_ok() && self.workflow_runs.remove(&id).is_some() {
                    self.persist
                        .write(PersistWrite::DeleteWorkflowRun(id.clone()));
                    let evidence_of = id.clone();
                    tokio::task::spawn_blocking(move || {
                        crate::daemon::workflow::evidence::remove_run(&evidence_of)
                    });
                }
                if delete_result.is_ok() {
                    self.drop_pending_permissions(&id);
                }
                // Capture project path before the task is removed so we can
                // clean up YAML backlog references afterwards.
                let project_path = self
                    .tasks
                    .get(&id)
                    .and_then(|t| self.project_path(&t.project));
                // A task's Terminal tab is scoped to the task, so deleting it
                // would orphan the PTY in a worktree about to be removed. Kill
                // it first, before the worktree goes away.
                if delete_result.is_ok() {
                    self.stop_worktree_borrowers(&id).await;
                    for terminal_id in self.agents.kill_for_task(&id) {
                        self.emit(Event::AgentExited { id: terminal_id });
                    }
                }
                // Removal off the loop: drop the map entry, spawn the git/fs
                // work. Terminals and session were stopped above (ADR 0002).
                if delete_result.is_ok() {
                    if let Some((project, base_repo, path, branch)) = self.worktree_for_removal(&id)
                    {
                        if let Some(mgr) = self.worktrees.get_mut(&project) {
                            mgr.forget(&id);
                        }
                        self.spawn_worktree_removal(base_repo, path, branch, id.clone());
                    }
                }
                if delete_result.is_ok() && self.tasks.remove(&id).is_some() {
                    self.tool_call_starts
                        .retain(|(task_id, _), _| task_id != &id);
                    self.last_session_update.remove(&id);
                    self.turn_updates.remove(&id);
                    self.resume_replay.remove(&id);
                    self.pending_resume.remove(&id);
                    self.pending_session_starts.remove(&id);
                    self.blocked_starts.remove(&id);
                    self.pending_workflow_starts.remove(&id);
                    // The run's task is gone — fail the run so it does not sit
                    // in Running until the stale-run sweep finds it.
                    self.automation_task_deleted(&id);
                    self.runner_task_deleted(&id);
                    self.peers_task_deleted(&id);
                    self.keepers_task_deleted(&id);
                    // Awaited, not queued: a failed delete is reported to the
                    // user, and dropping the error would leave a task that
                    // reappears on the next start with no explanation.
                    if let Err(error) = self.persist.ask(PersistAsk::DeleteTask(id.clone())).await {
                        delete_result = Err(error);
                    }
                    // Clear stale task_id from YAML backlog files.
                    if let Some(ref path) = project_path {
                        if let Err(e) = crate::daemon::backlog::clear_task_refs(path, &id) {
                            eprintln!("[daemon] YAML backlog cleanup failed for {id}: {e}");
                        }
                    }
                    let renders_of = id.clone();
                    tokio::task::spawn_blocking(move || {
                        crate::daemon::html_render::store::remove_task(&renders_of);
                        let _ = crate::daemon::scratch::remove(&renders_of, false);
                    });
                    self.emit(Event::TaskRemoved { id: id.clone() });
                    self.advisor_task_deleted(&id);
                    // Deleting a stage child mid-run fails that stage.
                    self.workflow_child_gone(&id).await;
                }
                let _ = reply.send(delete_result);
            }
            Command::Cleanup(Cleanup::Settled {
                project,
                kind,
                reply,
            }) => {
                self.delete_settled_tasks(project, kind, reply);
            }
            Command::SetTaskTitle { id, title } => {
                if let Some(task) = self.tasks.get_mut(&id) {
                    task.title = title;
                    task.updated_at = crate::daemon::task::now_secs();
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
            }
            Command::AdoptTask { id } => {
                // A Smith's thread stays hidden: on the board it would orphan
                // the Smith (ADR 0027 invariant 6).
                let thread = self.tasks.get(&id).is_some_and(|task| {
                    task.origin.as_deref() == Some(crate::daemon::actor::smiths::SMITH_ORIGIN)
                });
                if let Some(task) = self.tasks.get_mut(&id).filter(|_| !thread) {
                    task.origin = None;
                    task.updated_at = crate::daemon::task::now_secs();
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
            }

            #[cfg(test)]
            Command::SetTaskStatus { id, status } => {
                if let Some(task) = self.tasks.get_mut(&id) {
                    task.set_status(status);
                    let updated = task.clone();
                    self.persist(&updated);
                    self.emit(Event::TaskUpdated(updated));
                }
            }

            other => self.handle_worktree_command(other).await,
        }
    }
}
