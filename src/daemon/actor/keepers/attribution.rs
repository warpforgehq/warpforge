//! Who made a commit in a shared checkout (ADR 0030, *Product shape*): a
//! folder session is the committer only on positive evidence from the turn
//! in which HEAD moved; a commit nobody qualifies for is the owner's.

use std::collections::HashMap;
use std::path::Path;

use super::{KeeperCommand, Polled};
use crate::daemon::actor::{Command, Daemon};
use crate::daemon::keepers::is_commit_command;
use crate::daemon::task::{Task, TaskStatus};

/// What a folder task did in its current or just-ended turn.
#[derive(Debug, Default)]
pub(super) struct Evidence {
    /// The order of its latest commit call, and that call's id.
    commit: Option<(u64, String)>,
    /// Warpforge committed for it.
    warpforge: bool,
    /// Checkout-relative paths it wrote, each with the order of its last write.
    written: HashMap<String, u64>,
}

impl Daemon {
    /// Attribute this poll's new checkout HEADs. Among the project's folder
    /// tasks with evidence, a commit call outranks a written path and the
    /// latest one wins; with none, the HEAD is the owner's and sends no fix.
    /// @param results one entry per eligible task, as the poll read them
    pub(super) fn keepers_attribute_poll(&mut self, results: &[Polled]) {
        let mut members: HashMap<String, Vec<String>> = HashMap::new();
        let mut checkout: HashMap<String, (String, String, Option<Vec<String>>)> = HashMap::new();
        for result in results.iter().filter(|result| result.folder) {
            let Some(task) = self.tasks.get(&result.task_id) else {
                continue;
            };
            members
                .entry(task.project.clone())
                .or_default()
                .push(result.task_id.clone());
            if let (Some(branch), Some(head)) = (&result.branch, &result.head) {
                checkout
                    .entry(task.project.clone())
                    .or_insert_with(|| (branch.clone(), head.clone(), result.changed.clone()));
            }
        }
        for (project, (branch, head, changed)) in checkout {
            let seen = self
                .keepers
                .attributed_heads
                .insert(project.clone(), head.clone());
            // The first HEAD this daemon sees (a start) has no committer to
            // find; only a move after it is attributed.
            if seen.is_none_or(|seen| seen == head) {
                continue;
            }
            let changed = changed.as_deref();
            let tasks = members.remove(&project).unwrap_or_default();
            let ranked: Vec<((bool, u64), String)> = tasks
                .into_iter()
                .filter_map(|id| Some((self.keepers_evidence_rank(&id, &head, changed)?, id)))
                .collect();
            let Some((_, committer)) = ranked.iter().max().cloned() else {
                // Without a commit call, a HEAD that does not descend from the
                // last one is a switch or a reset: the new baseline, nobody's.
                if changed.is_some() {
                    self.keepers.unattributed.insert(project, head);
                }
                continue;
            };
            for (_, id) in &ranked {
                self.keepers.evidence.remove(id);
            }
            self.keepers.unattributed.remove(&project);
            self.keepers_claim(&committer, &branch);
        }
    }

    /// How strongly the task's turn claims `head`: a commit call ranks above
    /// a written path the new commits change, and a later one above an
    /// earlier one. A turn that began on `head` did not make it, and paths
    /// count only when `head` descends from the last attributed HEAD.
    fn keepers_evidence_rank(
        &self,
        task_id: &str,
        head: &str,
        changed: Option<&[String]>,
    ) -> Option<(bool, u64)> {
        if matches!(self.keepers.turn_heads.get(task_id), Some(Some(start)) if start == head) {
            return None;
        }
        let evidence = self.keepers.evidence.get(task_id)?;
        if let Some((order, _)) = &evidence.commit {
            return Some((true, *order));
        }
        changed?
            .iter()
            .filter_map(|path| evidence.written.get(path))
            .max()
            .map(|order| (false, *order))
    }

    /// A Warpforge commit made `head` for the task: it is no longer the
    /// owner's.
    pub(super) fn keepers_attributed(&mut self, task_id: &str, head: &str) {
        let Some(project) = self.tasks.get(task_id).map(|task| task.project.clone()) else {
            return;
        };
        let unattributed = self.keepers.unattributed.get(&project);
        if unattributed.is_some_and(|sha| sha == head) {
            self.keepers.unattributed.remove(&project);
        }
    }

    /// No session made the folder task's `head`, so no fix follows it.
    pub(super) fn keepers_unattributed(&self, task: &Task, head: &str) -> bool {
        let unattributed = self.keepers.unattributed.get(&task.project);
        task.worktree.is_none() && unattributed.is_some_and(|sha| sha == head)
    }

    fn keepers_next_order(&mut self) -> u64 {
        self.keepers.evidence_seq += 1;
        self.keepers.evidence_seq
    }

    /// A running folder task's tool call: a committing shell command is
    /// evidence until the call fails.
    /// @param task_id the session's task
    /// @param call_id the tool call's id
    /// @param kind the ACP tool kind
    /// @param title the tool call's title, a shell call's command line
    /// @param status the ACP tool call status
    pub(crate) fn keepers_tool_call(
        &mut self,
        task_id: &str,
        call_id: &str,
        kind: &str,
        title: &str,
        status: &str,
    ) {
        if !self.keepers_folder_running(task_id) || kind != "execute" {
            return;
        }
        let evidence = self.keepers.evidence.get(task_id);
        let known = evidence
            .and_then(|e| e.commit.as_ref())
            .is_some_and(|(_, id)| id == call_id);
        if status == "failed" {
            if known {
                if let Some(evidence) = self.keepers.evidence.get_mut(task_id) {
                    evidence.commit = None;
                }
            }
            return;
        }
        if known {
            return;
        }
        let Some(cwd) = self.task_repo_path(task_id) else {
            return;
        };
        if !is_commit_command(title, Path::new(&cwd)) {
            return;
        }
        let order = self.keepers_next_order();
        let evidence = self
            .keepers
            .evidence
            .entry(task_id.to_string())
            .or_default();
        evidence.commit = Some((order, call_id.to_string()));
    }

    /// A running folder task wrote `path`.
    /// @param task_id the session's task
    /// @param path the file, absolute or relative to the checkout
    pub(crate) fn keepers_wrote(&mut self, task_id: &str, path: &str) {
        if !self.keepers_folder_running(task_id) {
            return;
        }
        let Some(root) = self.task_repo_path(task_id) else {
            return;
        };
        let relative = Path::new(path)
            .strip_prefix(&root)
            .map(|rel| rel.to_string_lossy().into_owned())
            .unwrap_or_else(|_| path.to_string());
        let order = self.keepers_next_order();
        let evidence = self
            .keepers
            .evidence
            .entry(task_id.to_string())
            .or_default();
        evidence.written.insert(relative, order);
    }

    /// Warpforge's own commit for a folder task is evidence, in or out of a
    /// turn.
    pub(super) fn keepers_warpforge_committed(&mut self, task_id: &str) {
        let folder = self.tasks.get(task_id).map(|task| task.worktree.is_none());
        if folder != Some(true) {
            return;
        }
        let order = self.keepers_next_order();
        let evidence = self
            .keepers
            .evidence
            .entry(task_id.to_string())
            .or_default();
        evidence.commit = Some((order, String::new()));
        evidence.warpforge = true;
    }

    fn keepers_folder_running(&self, task_id: &str) -> bool {
        self.tasks
            .get(task_id)
            .is_some_and(|task| task.worktree.is_none() && task.status == TaskStatus::Running)
    }

    /// The turn that just ended is closed: its evidence is spent, and it
    /// claims the branch only when Warpforge committed for it and HEAD moved.
    pub(super) fn keepers_turn_committed(&mut self, task_id: &str, head: &str) -> bool {
        let start = self.keepers.turn_heads.remove(task_id).flatten();
        let warpforge = self
            .keepers
            .evidence
            .remove(task_id)
            .is_some_and(|evidence| evidence.warpforge);
        warpforge && start.is_none_or(|start| start != head)
    }

    /// A folder task's turn starts: its evidence starts over, and the
    /// checkout's HEAD is noted. A turn queued right behind one no poll has
    /// closed yet continues it, so the earlier turn's commit is not lost.
    pub(super) fn keepers_folder_turn_started(&mut self, task: &str, project: &str) {
        if self.keepers.turn_heads.contains_key(task) && self.keepers.evidence.contains_key(task) {
            return;
        }
        let head = self.keepers.folder_heads.get(project).cloned();
        self.keepers.turn_heads.insert(task.to_string(), head);
        self.keepers.evidence.remove(task);
        self.keepers_read_turn_head(task);
    }

    /// The last poll's HEAD can be 20 s old; read the checkout's HEAD now so
    /// a turn that starts right after another session's commit is not taken
    /// for its author.
    fn keepers_read_turn_head(&self, task_id: &str) {
        let Some(cwd) = self.task_repo_path(task_id) else {
            return;
        };
        let git = self.keepers.git.clone();
        let cmd_tx = self.cmd_tx.clone();
        let task_id = task_id.to_string();
        tokio::spawn(async move {
            let head = git.head(&cwd).await;
            let read = KeeperCommand::TurnHead { task_id, head };
            let _ = cmd_tx.send(Command::Keepers(read)).await;
        });
    }

    /// Keep the HEAD read at the start of a turn that is still running.
    /// @param task_id the task whose turn started
    /// @param head the checkout's HEAD then, `None` when it could not be read
    pub(super) fn keepers_turn_head(&mut self, task_id: &str, head: Option<String>) {
        let running = self
            .tasks
            .get(task_id)
            .is_some_and(|task| task.status == TaskStatus::Running);
        if let (true, Some(head), Some(start)) =
            (running, head, self.keepers.turn_heads.get_mut(task_id))
        {
            *start = Some(head);
        }
    }
}
