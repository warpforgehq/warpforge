use std::path::PathBuf;

use anyhow::Result;

use warpforge_protocol as wire;

use crate::daemon::acp::{spawn_acp_session, TurnInitiator};
use crate::daemon::actor::advisor::prompt::EXECUTOR_NUDGE;
use crate::daemon::actor::prompt::bridge_env;
use crate::daemon::actor::prompt::mcp_servers;
use crate::daemon::actor::prompt::MEMORY_SYSTEM;
use crate::daemon::actor::PendingSessionStart;
use crate::daemon::actor::{Daemon, Event};
use crate::daemon::task::TaskStatus;
use crate::daemon::worktree::{StartPoint, WorktreeManager};
use crate::mcp::identity::BridgeMode;

mod guidance;

pub(crate) struct WorktreeRequest {
    pub(crate) project: String,
    pub(crate) base_repo: PathBuf,
    pub(crate) task_id: String,
    /// What a conversation branch inherits from. Wins over `start`.
    pub(crate) source: Option<BranchSource>,
    /// Where the checkout starts when it is not a conversation branch.
    pub(crate) start: StartPoint,
}

/// Where a branched conversation picks up from.
pub(crate) struct BranchSource {
    /// The source task's own branch, when it has a worktree. `None` means the
    /// source works in the project checkout, so the branch starts from HEAD.
    pub(crate) base_branch: Option<String>,
    /// The working tree whose uncommitted changes carry over.
    pub(crate) path: PathBuf,
}

/// A finished checkout: its project, the worktree, and why the project's
/// copy/setup step failed, if it did.
pub(crate) type WorktreeCreated = (String, crate::daemon::worktree::Worktree, Option<String>);

impl WorktreeRequest {
    pub(crate) async fn run(self) -> Result<WorktreeCreated, String> {
        let created = match self.source {
            Some(ref source) => {
                crate::daemon::worktree::create_branched_detached(
                    &self.base_repo,
                    &self.task_id,
                    source.base_branch.as_deref(),
                    &source.path,
                )
                .await
            }
            None => {
                crate::daemon::worktree::create_started(&self.base_repo, &self.task_id, &self.start)
                    .await
            }
        };
        // `{:#}` keeps the context chain: the top line alone says only
        // "failed to copy working state", never which git step failed.
        let wt = created.map_err(|e| format!("{e:#}"))?;
        let setup_error = crate::daemon::worktree::apply_config(&self.base_repo, &wt).await;
        Ok((self.project, wt, setup_error))
    }
}

impl Daemon {
    pub(crate) fn start_pending_session(&mut self, task_id: &str, start: PendingSessionStart) {
        self.start_session(
            task_id,
            &start.project,
            &start.agent,
            &start.prompt,
            start.include_runtime_context,
            None,
            start.attachments,
            start.default_model,
            start.config_overrides,
        );
    }

    /// Resolve everything a worktree checkout needs from actor state, so the
    /// git work itself can run without borrowing the actor.
    pub(crate) fn worktree_request(
        &mut self,
        task_id: &str,
        project: &str,
        branched_from: Option<&str>,
        start: StartPoint,
    ) -> Option<WorktreeRequest> {
        let path = self.project_path(project)?;
        // A chat's folder is not a checkout, so a task continued from one
        // starts fresh rather than inheriting its tree.
        let branched_from = branched_from.filter(|src| !self.is_chat(src));
        // Resolve the source's working directory before borrowing the manager.
        // A source task without a worktree runs in the project checkout, and
        // that is still the tree its branch must inherit from.
        let source_path = branched_from.and_then(|src| self.task_repo_path(src));
        let source_owner = branched_from
            .and_then(|src| self.tasks.get(src)?.worktree_owner())
            .map(str::to_string);
        let mgr = self
            .worktrees
            .entry(project.to_string())
            .or_insert_with(|| WorktreeManager::new(std::path::PathBuf::from(&path)));
        let base_branch = source_owner.and_then(|src| mgr.source_state(&src).map(|(b, _)| b));
        let source = source_path.map(|path| BranchSource {
            base_branch,
            path: PathBuf::from(path),
        });
        Some(WorktreeRequest {
            project: project.to_string(),
            base_repo: mgr.base_repo().to_path_buf(),
            task_id: task_id.to_string(),
            source,
            start,
        })
    }

    /// Resolve the git/fs inputs for removing a task's worktree, falling back
    /// to its recorded path and the deterministic branch name when the manager
    /// has no entry. `None` for a borrowed worktree: only its owner removes it.
    pub(crate) fn worktree_for_removal(
        &self,
        task_id: &str,
    ) -> Option<(String, PathBuf, PathBuf, String)> {
        let task = self
            .tasks
            .get(task_id)
            .filter(|task| !task.borrows_worktree())?;
        let recorded = task.worktree.as_ref()?;
        let resolved = self.worktrees.get(&task.project).and_then(|mgr| {
            mgr.get(task_id)
                .map(|wt| (mgr.base_repo().to_path_buf(), wt.branch.clone()))
        });
        let (base_repo, branch) = match resolved {
            Some(resolved) => resolved,
            None => (
                PathBuf::from(self.project_path(&task.project)?),
                format!("warpforge/task/{task_id}"),
            ),
        };
        Some((
            task.project.clone(),
            base_repo,
            PathBuf::from(recorded),
            branch,
        ))
    }

    /// Run a detached worktree removal off the actor loop. The actor has
    /// already dropped the entry from its maps; only the git/fs work runs here.
    pub(crate) fn spawn_worktree_removal(
        &self,
        base_repo: PathBuf,
        path: PathBuf,
        branch: String,
        task_id: String,
    ) {
        #[cfg(test)]
        let remover = self.remove_worktree;
        #[cfg(not(test))]
        let remover = crate::daemon::worktree::default_remover;
        tokio::spawn(async move {
            if let Err(e) = remover(base_repo, path, branch).await {
                eprintln!("[daemon] worktree cleanup failed for {task_id}: {e}");
            }
        });
    }

    /// A checkout that could not be created must not quietly run the task in
    /// the project checkout. Block it so the "needs you" rail surfaces the
    /// git error; sending a message retries it unisolated.
    pub(crate) fn worktree_failed(&mut self, task_id: &str, error: &str) {
        if let Some(task) = self.tasks.get_mut(task_id) {
            task.worktree = None;
            task.blocked_reason = Some(format!(
                "could not create an isolated worktree: {error}; send a message to run it in \
                 the project checkout instead, or delete the task"
            ));
            task.set_status(TaskStatus::Blocked);
            let updated = task.clone();
            self.persist(&updated);
            self.emit(Event::TaskUpdated(updated));
        }
    }

    /// The checkout exists but the project's copy/setup step failed. Block the
    /// task like a failed checkout, keeping the worktree; sending a message
    /// starts it there anyway.
    pub(crate) fn worktree_setup_failed(&mut self, task_id: &str, error: &str) {
        if let Some(task) = self.tasks.get_mut(task_id) {
            task.blocked_reason = Some(format!(
                "worktree setup failed: {error}; send a message to work in the worktree \
                 anyway, or delete the task"
            ));
            task.set_status(TaskStatus::Blocked);
            let updated = task.clone();
            self.persist(&updated);
            self.emit(Event::TaskUpdated(updated));
        }
    }

    #[allow(clippy::too_many_arguments)]
    /// If the task has a worktree, the agent runs in the worktree directory
    /// instead of the project root — so its edits are isolated.
    /// Start a session whose worktree checkout has finished.
    pub(crate) fn start_session(
        &mut self,
        task_id: &str,
        project: &str,
        agent: &str,
        prompt: &str,
        include_runtime_context: bool,
        resume: Option<String>,
        attachments: Vec<wire::PromptAttachment>,
        default_model: Option<String>,
        config_overrides: std::collections::HashMap<String, String>,
    ) {
        // Resolve cwd: worktree path if set, otherwise project root.
        let cwd = self
            .advisor_cwd(task_id)
            .or_else(|| self.task_repo_path(task_id))
            .or_else(|| self.project_path(project));
        let Some(cwd) = cwd else {
            self.drop_session(task_id);
            self.block_session_start(
                task_id,
                format!(
                    "project `{project}` is not registered; add it to Warpforge or \
                     delete the task"
                ),
            );
            return;
        };
        let command = self.resolve_agent_command(agent);
        if let Some(reason) = self
            .borrowed_worktree_refusal(task_id)
            .or_else(|| self.smith_start_refusal(task_id))
        {
            self.drop_session(task_id);
            self.block_session_start(task_id, reason);
            return;
        }
        let (smith_meta, smith_prefix, smith_delivery) = self
            .smith_session_start(task_id, &command, !prompt.is_empty())
            .map(|start| (start.meta, start.prefix, start.delivery))
            .unwrap_or_default();
        let mut env = self.resolve_agent_env(agent, self.spawn_account(task_id));
        // Bind the task to the account it is starting on, so a later resume goes
        // back to the same home even after the active account changed. Recorded
        // before the session exists, because that is the only moment the answer
        // is unambiguous.
        if let Some(account) = crate::daemon::accounts::select_for_spawn(
            &self.accounts,
            self.agent_id_of(agent),
            self.spawn_account(task_id),
        )
        .map(|account| account.id.clone())
        {
            if let Some(task) = self.tasks.get_mut(task_id) {
                if task.account_id.as_deref() != Some(account.as_str()) {
                    task.account_id = Some(account);
                    let updated = task.clone();
                    self.persist(&updated);
                }
            }
        }
        // Every session gets the warpforge MCP bridge (read service logs,
        // restart a service, …). An orchestrator-chat session additionally gets
        // the orchestrator system preamble and, via WF_MODE=orchestrator, the
        // spawn_agent / read_inbox tools. A plain task gets the core tools only.
        let mode = self.session_bridge_mode(task_id);
        let is_orchestrator = mode.is_orchestrator();
        let mut mcp_servers = mcp_servers(task_id, project, mode);
        bridge_env(&mut env, task_id, project, mode);
        crate::mcp::bench_log::forward(&mut mcp_servers);
        self.chat_bridge(task_id, &mut env, &mut mcp_servers);
        self.smith_thread_env(task_id, agent, &mut env);
        // A resume keeps whatever mode the person chose; only a fresh start
        // falls back to auto. The advisor's read-only mode still wins.
        let config_overrides = if resume.is_none() {
            self.with_default_mode(agent, config_overrides)
        } else {
            config_overrides
        };
        let config_overrides = self.advisor_overrides(task_id, agent, config_overrides);
        let memory_prefix = if self.memory.enabled() {
            format!("{MEMORY_SYSTEM}\n\n")
        } else {
            String::new()
        };
        // The Assistant tab's own session: the instruction rides every turn,
        // because the follow-up questions are where prose creeps back in.
        let pr_assistant_prefix = if crate::daemon::actor::pr_assistant::is_pr_assistant(
            self.tasks.get(task_id).and_then(|t| t.origin.as_deref()),
        ) {
            format!(
                "{}\n\n",
                crate::daemon::actor::pr_assistant::PR_ASSISTANT_SYSTEM
            )
        } else {
            String::new()
        };
        let base_prompt = if is_orchestrator {
            let lead = guidance::orchestrator(
                &self.available_agent_ids(),
                &self.available_workflow_ids(project),
            );
            let shared = guidance::shared();
            format!("{memory_prefix}{lead}{shared}{prompt}")
        } else if mode == BridgeMode::Advisor {
            prompt.to_string()
        } else {
            let created_with_advisor = self
                .tasks
                .get(task_id)
                .and_then(|task| task.advisor.as_ref())
                .is_some_and(|advisor| !advisor.on_request);
            let nudge = if created_with_advisor {
                format!("{EXECUTOR_NUDGE}\n\n")
            } else {
                String::new()
            };
            let shared = guidance::shared();
            format!("{memory_prefix}{pr_assistant_prefix}{shared}{nudge}{prompt}")
        };
        let full_prompt = match self.runtime_context(project, task_id, include_runtime_context) {
            Some(ctx) => format!("{ctx}\n\n{base_prompt}"),
            None => base_prompt,
        };
        let follow_up = if resume.is_none() {
            self.workflow_follow_up_preface(task_id)
        } else {
            String::new()
        };
        let full_prompt = format!("{smith_prefix}{follow_up}{full_prompt}");
        let prepared_prompt = match crate::daemon::prompt::prepare_prompt(
            std::path::Path::new(&cwd),
            full_prompt,
            &attachments,
        ) {
            Ok(prepared) => {
                let mut prepared = if prompt.is_empty() {
                    prepared
                } else {
                    self.peers_prepare(task_id, TurnInitiator::Initial, None, prepared)
                };
                prepared.smith = smith_delivery;
                prepared
            }
            Err(error) => {
                self.block_session_start(task_id, error);
                return;
            }
        };
        if !prompt.is_empty() || !prepared_prompt.summaries.is_empty() {
            self.emit_session_unless_last_duplicate(
                task_id,
                wire::SessionUpdate::UserMessage {
                    text: prompt.to_string(),
                    attachments: prepared_prompt.summaries.clone(),
                },
            );
        }
        match spawn_acp_session(
            task_id.to_string(),
            command,
            cwd,
            prepared_prompt,
            resume,
            mcp_servers,
            self.acp_tx.clone(),
            Some(self.policy_tx.clone()),
            default_model,
            config_overrides,
            env,
            Some(crate::daemon::acp::SessionSetup {
                meta: smith_meta,
                additional_directories: self.tasks.get(task_id).map_or_else(Vec::new, |task| {
                    crate::daemon::spaces::additional_directories(&task.workspace_folders)
                }),
            }),
        ) {
            Ok(handle) => {
                self.sessions.insert(task_id.to_string(), handle);
            }
            Err(e) => {
                self.drop_session(task_id);
                self.block_session_start(task_id, format!("failed to start agent: {e}"));
            }
        }
    }

    fn block_session_start(&mut self, task_id: &str, reason: String) {
        if let Some(task) = self.tasks.get_mut(task_id) {
            task.blocked_reason = Some(reason);
            task.set_status(TaskStatus::Blocked);
            self.publish_session_task(task_id);
        }
    }

    /// Reconcile the session's status with its checkout before publishing it.
    /// A held folder must be recoverable whenever the agent is idle (ADR 0023).
    pub(crate) fn publish_session_task(&mut self, task_id: &str) {
        let held = self
            .runner_held_checkout(task_id)
            .map(Self::checkout_held_reason);
        let Some(task) = self.tasks.get_mut(task_id) else {
            return;
        };
        if let Some(reason) = held.filter(|_| {
            matches!(
                task.status,
                TaskStatus::Waiting | TaskStatus::Blocked | TaskStatus::Interrupted
            )
        }) {
            if task.blocked_kind != Some(wire::TaskBlockedKind::CheckoutHeld) {
                // Keep a session failure visible alongside the recovery action.
                task.blocked_reason = Some(match task.blocked_reason.take() {
                    Some(error) if error != reason => format!("{error}\n{reason}"),
                    _ => reason,
                });
                task.blocked_kind = Some(wire::TaskBlockedKind::CheckoutHeld);
            }
            if task.status != TaskStatus::Blocked {
                task.set_status(TaskStatus::Blocked);
            }
        }
        let updated = task.clone();
        self.persist(&updated);
        self.emit(Event::TaskUpdated(updated));
    }

    /// Forget a task's session handle. Every teardown and failure goes
    /// through here, so peer state is reconciled with it (ADR 0026).
    /// @param task_id the task whose session is gone
    /// @returns the handle, for a caller that still has to stop it
    pub(crate) fn drop_session(&mut self, task_id: &str) -> Option<crate::daemon::acp::AcpHandle> {
        let handle = self.sessions.remove(task_id);
        self.peers_session_gone(task_id);
        handle
    }
}
