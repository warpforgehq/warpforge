//! Keepers (ADR 0030), the actor glue: the per-task mirror of keeper runs and
//! findings, the HEAD poll, the read-only checker sessions, and the one
//! exhaustive match over `KeeperCommand`.

mod attribution;
mod checker;
pub(crate) mod checkout;
mod finish;
mod fix_turn;
mod fixer;
mod loops;
mod mirror;
mod owner;
mod ready;
mod send;
#[cfg(test)]
mod tests;
mod trigger;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use tokio::sync::{mpsc, oneshot};
use warpforge_protocol as wire;

use crate::daemon::acp::TurnInitiator;
use crate::daemon::actor::{Command, Daemon};
use crate::daemon::keepers::{precision, Change, GitSource, HeadWatch, KeeperState};
use crate::daemon::store::Store;

pub(crate) use ready::ReadyRead;
pub(crate) use trigger::spawn_poll;

/// `Task::origin` of a keeper's checker task.
pub(crate) const KEEPER_ORIGIN: &str = "keeper";

type Reply<T> = oneshot::Sender<Result<T, String>>;

/// Send one prompt through `SessionPrompt`, so a lost session resumes the way
/// a person's message would, and await the daemon's answer.
/// @returns the failure to report, if any
pub(super) async fn deliver_prompt(
    cmd_tx: mpsc::Sender<Command>,
    task_id: String,
    text: String,
    initiator: TurnInitiator,
) -> Result<(), String> {
    let (reply, answer) = oneshot::channel();
    let sent = cmd_tx
        .send(Command::SessionPrompt {
            task_id,
            text,
            attachments: Vec::new(),
            initiator,
            peer_message: None,
            reply,
        })
        .await;
    match (sent, answer.await) {
        (Ok(()), Ok(Ok(()))) => Ok(()),
        (_, Ok(Err(error))) => Err(error),
        _ => Err("the daemon is shutting down".to_string()),
    }
}

pub enum KeeperCommand {
    /// A task's switches, runs, findings and per-keeper precision.
    State {
        task_id: String,
        reply: Reply<wire::KeeperTaskState>,
    },
    /// A PR created by the user claims its folder branch for the root owner.
    PrCreated {
        task_id: String,
        branch: String,
        reply: Reply<()>,
    },
    /// Read eligible tasks' HEADs now.
    Poll,
    /// `git.commit` succeeded in the task: check it without waiting to settle.
    Committed { task_id: String },
    /// What a poll read, one entry per eligible task.
    Polled { results: Vec<Polled> },
    /// A task's change was read for the keepers due on `head`.
    Gathered {
        task_id: String,
        head: String,
        trigger: wire::KeeperWhen,
        keepers: Vec<wire::KeeperDefinition>,
        change: Result<Change, String>,
    },
    /// A later run's prompt did not reach the checker's session.
    Undelivered { run_id: String, error: String },
    /// A run's `time_limit` elapsed.
    Deadline { run_id: String },
    /// The task's worktree was read for the fix gate: its HEAD and whether
    /// it is clean.
    Gated {
        task_id: String,
        head: String,
        quiet: Result<(String, bool), String>,
    },
    /// The fix prompt did not reach the task's session.
    FixUndelivered { task_id: String, error: String },
    /// The checkout's HEAD, read when a folder task's turn started.
    TurnHead {
        task_id: String,
        head: Option<String>,
    },
    /// The owner rejects a finding.
    Dismiss {
        task_id: String,
        finding_id: String,
        reason: Option<String>,
        reply: Reply<()>,
    },
    /// The owner accepts the fixer's reply to a finding.
    AcceptReply {
        task_id: String,
        finding_id: String,
        reply: Reply<()>,
    },
    /// The owner's answer to a stopped fix loop.
    Decide {
        task_id: String,
        keeper_id: String,
        decision: wire::KeeperDecision,
        rounds: Option<u32>,
        note: Option<String>,
        reply: Reply<()>,
    },
    SetSwitch {
        task_id: String,
        keeper_id: String,
        on: bool,
        reply: Reply<()>,
    },
    /// The owner sends a keeper's open findings to the task's agent.
    SendFindings {
        task_id: String,
        keeper_id: String,
        reply: Reply<()>,
    },
    /// What `SendFindings` read off the loop: the keeper's name and the
    /// worktree's files with uncommitted changes.
    SendRead {
        task_id: String,
        keeper_id: String,
        name: String,
        changed: Result<Vec<String>, String>,
        reply: Reply<()>,
    },
    /// Run the task's `when: ready` keepers on its HEAD now; replies with
    /// the keeper ids started.
    CheckReady {
        task_id: String,
        reply: Reply<(String, Vec<String>)>,
    },
    /// What `CheckReady` read off the loop.
    ReadyRead {
        task_id: String,
        read: ReadyRead,
        reply: Reply<(String, Vec<String>)>,
    },
    #[cfg(test)]
    Script(GitSource),
    /// A test's stand-in for a session's `TurnStarted`.
    #[cfg(test)]
    TurnBegan { task_id: String },
}

/// One eligible task as a poll saw it.
#[derive(Debug, Clone)]
pub struct Polled {
    pub task_id: String,
    pub head: Option<String>,
    /// The task's `when: commit` keepers that are on.
    pub keepers: Vec<wire::KeeperDefinition>,
    /// The task has no worktree and shares the project's checkout.
    pub folder: bool,
    /// For a `folder` task, the checkout's branch unless it is the base.
    pub branch: Option<String>,
    /// For a `folder` task whose HEAD moved, the paths the new commits change;
    /// `None` when the new HEAD does not descend from the last attributed one.
    pub changed: Option<Vec<String>>,
}

/// A run handed to a checker and not finished yet.
struct InFlight {
    task_id: String,
    checker_task_id: String,
    definition: wire::KeeperDefinition,
    /// The prompt reached the checker's session.
    dispatched: bool,
    /// The checker's turn for it began; only its end is the result.
    started: bool,
    reasked: bool,
    superseded: bool,
    baseline_cost: Option<f64>,
}

/// Authoritative while the daemon runs; the tables are written behind it.
#[derive(Default)]
pub(crate) struct KeepersState {
    by_task: HashMap<String, KeeperState>,
    watches: HashMap<String, HeadWatch>,
    /// (task, keeper) whose change is being read.
    gathering: HashSet<(String, String)>,
    in_flight: HashMap<String, InFlight>,
    /// A checker session's latest running cost in USD, by checker task.
    costs: HashMap<String, f64>,
    polling: bool,
    poll_again: bool,
    git: GitSource,
    /// Each eligible task's `when: commit` keepers that are on, as last polled.
    on: HashMap<String, Vec<wire::KeeperDefinition>>,
    /// A task's fix prompt from "findings ready" to the end of its turn.
    fixes: HashMap<String, Fix>,
    /// Each task's latest `CheckReady`.
    ready: HashMap<String, Ready>,
    /// Each project's shared checkout HEAD, as the last poll read it.
    folder_heads: HashMap<String, String>,
    /// Each project's checkout HEAD last attributed to a folder task, or
    /// settled as a hand commit: a poll only attributes a genuinely new HEAD.
    attributed_heads: HashMap<String, String>,
    /// A folder task's checkout HEAD when its current turn started.
    turn_heads: HashMap<String, Option<String>>,
    /// What each folder task did in its current or just-ended turn that can
    /// make it a commit's author.
    evidence: HashMap<String, attribution::Evidence>,
    /// Orders commit calls and writes across sessions.
    evidence_seq: u64,
    /// Each project's checkout HEAD that no session made: no fix follows it.
    unattributed: HashMap<String, String>,
}

/// The ready keepers asked for on one HEAD; the fixer waits for all of them.
struct Ready {
    head: String,
    keepers: Vec<wire::KeeperDefinition>,
    /// Asked for while every checker slot was taken.
    queued: Vec<wire::KeeperDefinition>,
}

struct Fix {
    head: String,
    keepers: Vec<String>,
    phase: FixPhase,
}

enum FixPhase {
    Waiting(String),
    /// The worktree is being read off the loop.
    Gating,
    /// Handed to the task's session.
    Sent {
        /// In the prompt's order: its `[n]` is `findings[n - 1]`.
        findings: Vec<String>,
        /// Each keeper's loop before the hand-over, restored when the turn
        /// is cut short.
        prior: Vec<(String, wire::KeeperLoop)>,
    },
}

/// Read every task's keeper rows once at startup.
/// @param store the daemon's store, when it opened
/// @returns the mirror the actor starts with
pub(crate) fn load_state(store: Option<&Arc<Mutex<Store>>>) -> KeepersState {
    let by_task = match store.map(|s| s.lock()) {
        Some(Ok(store)) => store.load_keeper_state().unwrap_or_else(|error| {
            eprintln!("[daemon] loading keeper state: {error:#}");
            HashMap::new()
        }),
        _ => HashMap::new(),
    };
    KeepersState {
        by_task,
        ..Default::default()
    }
}

impl Daemon {
    pub(crate) async fn handle_keeper_command(&mut self, cmd: KeeperCommand) {
        match cmd {
            KeeperCommand::State { task_id, reply } => {
                let _ = reply.send(self.keeper_task_state(&task_id));
            }
            KeeperCommand::Poll => self.keepers_poll(),
            KeeperCommand::Committed { task_id } => {
                self.keepers_warpforge_committed(&task_id);
                self.keepers_nudge(&task_id);
            }
            KeeperCommand::Polled { results } => self.keepers_polled(results),
            KeeperCommand::Gathered {
                task_id,
                head,
                trigger,
                keepers,
                change,
            } => self.keepers_gathered(&task_id, &head, trigger, keepers, change),
            KeeperCommand::Undelivered { run_id, error } => {
                self.keeper_run_failed(&run_id, wire::KeeperOutcome::Error, error);
            }
            KeeperCommand::Deadline { run_id } => self.keeper_deadline(&run_id),
            KeeperCommand::Gated {
                task_id,
                head,
                quiet,
            } => self.keepers_fix_gated(&task_id, &head, quiet),
            KeeperCommand::TurnHead { task_id, head } => self.keepers_turn_head(&task_id, head),
            KeeperCommand::FixUndelivered { task_id, error } => {
                self.keepers_fix_revert(&task_id, Some(error));
            }
            KeeperCommand::Dismiss {
                task_id,
                finding_id,
                reason,
                reply,
            } => {
                let _ = reply.send(self.keepers_dismiss(&task_id, &finding_id, reason));
            }
            KeeperCommand::AcceptReply {
                task_id,
                finding_id,
                reply,
            } => {
                let _ = reply.send(self.keepers_accept_reply(&task_id, &finding_id));
            }
            KeeperCommand::Decide {
                task_id,
                keeper_id,
                decision,
                rounds,
                note,
                reply,
            } => {
                let outcome = self.keepers_decide(&task_id, &keeper_id, decision, rounds, note);
                let _ = reply.send(outcome);
            }
            KeeperCommand::SetSwitch {
                task_id,
                keeper_id,
                on,
                reply,
            } => {
                let _ = reply.send(self.keepers_set_switch(&task_id, &keeper_id, on));
            }
            KeeperCommand::SendFindings {
                task_id,
                keeper_id,
                reply,
            } => self.keepers_send_read(&task_id, &keeper_id, reply),
            KeeperCommand::SendRead {
                task_id,
                keeper_id,
                name,
                changed,
                reply,
            } => {
                let sent = self.keepers_send_findings(&task_id, &keeper_id, &name, changed);
                let _ = reply.send(sent);
            }
            KeeperCommand::PrCreated {
                task_id,
                branch,
                reply,
            } => {
                self.keepers_claim(&task_id, &branch);
                let _ = reply.send(Ok(()));
            }
            KeeperCommand::CheckReady { task_id, reply } => {
                self.keepers_check_ready(&task_id, reply);
            }
            KeeperCommand::ReadyRead {
                task_id,
                read,
                reply,
            } => {
                let _ = reply.send(self.keepers_ready_read(&task_id, read));
            }
            #[cfg(test)]
            KeeperCommand::Script(git) => self.keepers.git = git,
            #[cfg(test)]
            KeeperCommand::TurnBegan { task_id } => self.keepers_turn_started(&task_id),
        }
    }

    fn keeper_task_state(&self, task_id: &str) -> Result<wire::KeeperTaskState, String> {
        let task = self
            .tasks
            .get(task_id)
            .ok_or_else(|| format!("unknown task {task_id}"))?;
        let state = self.keepers.task(task_id).cloned().unwrap_or_default();
        let project_states = self
            .tasks
            .values()
            .filter(|other| other.project == task.project)
            .filter_map(|other| self.keepers.task(&other.id));
        let loops = state
            .runs
            .iter()
            .map(|run| run.keeper_id.clone())
            .collect::<HashSet<_>>()
            .into_iter()
            .map(|keeper_id| {
                let fix = self.keeper_loop_state(task_id, &keeper_id);
                (keeper_id, fix)
            })
            .collect();
        Ok(wire::KeeperTaskState {
            task_id: task_id.to_string(),
            switches: task
                .keepers
                .as_ref()
                .map(wire::TaskKeepers::for_clients)
                .unwrap_or_default(),
            loops,
            runs: state.runs,
            findings: state.findings,
            precision: precision(project_states),
        })
    }

    /// A deleted task takes its checkers with it; a deleted checker fails
    /// the run it was on.
    pub(crate) fn keepers_task_deleted(&mut self, task_id: &str) {
        self.keepers.forget_task(task_id);
        self.keepers.watches.remove(task_id);
        self.keepers.on.remove(task_id);
        self.keepers.fixes.remove(task_id);
        self.keepers.ready.remove(task_id);
        self.keepers.gathering.retain(|(task, _)| task != task_id);
        self.keepers
            .in_flight
            .retain(|_, run| run.task_id != task_id);
        self.keepers.costs.remove(task_id);
        let lost: Vec<String> = self
            .keepers
            .in_flight
            .iter()
            .filter(|(_, run)| run.checker_task_id == task_id)
            .map(|(id, _)| id.clone())
            .collect();
        for run_id in lost {
            let error = "the checker's task was deleted".to_string();
            self.keeper_run_failed(&run_id, wire::KeeperOutcome::Error, error);
        }
        let checkers: Vec<String> = self
            .tasks
            .values()
            .filter(|task| {
                task.origin.as_deref() == Some(KEEPER_ORIGIN)
                    && task.parent_task_id.as_deref() == Some(task_id)
            })
            .map(|task| task.id.clone())
            .collect();
        for id in checkers {
            let cmd_tx = self.cmd_tx.clone();
            tokio::spawn(async move {
                let (reply, _) = oneshot::channel();
                let _ = cmd_tx
                    .send(crate::daemon::actor::Command::DeleteTask { id, reply })
                    .await;
            });
        }
    }
}
