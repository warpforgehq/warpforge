//! A bounded, redacted look at what an external task has produced: the latest
//! turn's text, the stage report, review findings, and the changes in its own
//! worktree. Every section says whether it is `available`, `empty` or
//! `unavailable`, so "nothing" is never mistaken for "could not read".

use serde_json::{json, Value};
use warpforge_protocol as wire;

use super::command::Reply;
use super::external_changes::changes;
use crate::daemon::actor::Daemon;
use crate::daemon::runtime::store_read;
use crate::daemon::workflow::{Finding, WorkflowRun};
use crate::external_mcp::{
    control::TaskOutput,
    redact::{show, Keep},
    Config,
};

const PROGRESS: usize = 6_000;
const REPORT: usize = 8_000;
const FINDING: usize = 1_200;
const FINDINGS: usize = 30;
const TOOLS: usize = 10;
const HISTORY_ROWS: u32 = 600;

/// A text section, from its end when the newest words matter most.
fn section(text: Option<&str>, worktree: Option<&str>, limit: usize, keep: Keep) -> Value {
    match text.filter(|text| !text.trim().is_empty()) {
        Some(text) => {
            let shown = show(text, worktree, limit, keep);
            json!({
                "status": "available",
                "text": shown.text,
                "truncated": shown.truncated,
                "redacted": shown.redacted,
            })
        }
        None => json!({ "status": "empty" }),
    }
}

fn unavailable(reason: &str) -> Value {
    json!({ "status": "unavailable", "reason": reason })
}

/// The text of the newest turn that said anything.
fn latest_text(updates: &[(Option<u64>, wire::SessionUpdate)]) -> String {
    let mut chunks = Vec::new();
    for (_, update) in updates.iter().rev() {
        match update {
            wire::SessionUpdate::AgentText { text } => chunks.push(text.as_str()),
            wire::SessionUpdate::TurnEnded { .. } | wire::SessionUpdate::UserMessage { .. }
                if !chunks.is_empty() =>
            {
                break
            }
            _ => {}
        }
    }
    chunks.reverse();
    chunks.concat()
}

fn recent_tools(
    updates: &[(Option<u64>, wire::SessionUpdate)],
    worktree: Option<&str>,
) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    let mut tools: Vec<Value> = updates
        .iter()
        .rev()
        .filter_map(|(at, update)| match update {
            wire::SessionUpdate::ToolCall {
                tool_call_id,
                title,
                status,
                ..
            } if seen.insert(tool_call_id.clone()) => Some(json!({
                "at": at,
                "title": show(title, worktree, 200, Keep::Start).text,
                "status": status,
            })),
            _ => None,
        })
        .take(TOOLS)
        .collect();
    tools.reverse();
    tools
}

fn findings(list: &[Finding], worktree: Option<&str>) -> Vec<Value> {
    let clean = |text: &str, limit: usize| show(text, worktree, limit, Keep::Start).text;
    list.iter()
        .take(FINDINGS)
        .map(|finding| {
            json!({
                "severity": finding.severity,
                "file": finding.file.as_deref().map(|file| clean(file, 300)),
                "line": finding.line,
                "description": clean(&finding.description, FINDING),
                "snippet": finding.snippet.as_deref().map(|snippet| clean(snippet, 400)),
                "reviewer": clean(&finding.reviewer, 100),
            })
        })
        .collect()
}

fn review(run: Option<&WorkflowRun>, worktree: Option<&str>) -> Value {
    let Some(run) = run else {
        return unavailable("the task has no workflow run yet");
    };
    let Some(verdict) = run.last_verdict.as_ref() else {
        return json!({ "status": "empty", "reason": "no review round has finished" });
    };
    json!({
        "status": "available",
        "verdict": verdict,
        "round": run.round,
        "open_findings": findings(&run.open_findings, worktree),
        "deferred_findings": findings(&run.deferred_findings, worktree),
        "truncated": run.open_findings.len() > FINDINGS || run.deferred_findings.len() > FINDINGS,
    })
}

impl Daemon {
    pub(super) async fn runner_external_output(
        &mut self,
        config: &Config,
        request: TaskOutput,
        reply: Reply<Value>,
    ) {
        if let Err(error) = request.validate() {
            let _ = reply.send(Err(error));
            return;
        }
        if let Err(error) = self.external_authorized(config, &request.task_id).await {
            let _ = reply.send(Err(error));
            return;
        }
        let task_id = request.task_id.as_str();
        let task = self.tasks.get(task_id);
        let worktree = task.and_then(|task| task.worktree.clone());
        let base = task.and_then(|task| task.base_branch.clone());
        let run = self.workflow_runs.get(task_id).cloned();
        // The running stage's sessions, or the last one that ran.
        let current = self.external_stage_sessions(task_id);
        let sessions: Vec<(String, &'static str, bool)> = if current.is_empty() {
            run.as_ref()
                .and_then(|run| run.history.last())
                .map(|record| vec![(record.task_id.clone(), record.kind.label(), false)])
                .unwrap_or_default()
        } else {
            current
                .iter()
                .map(|(id, stage)| (id.clone(), stage.label(), true))
                .collect()
        };
        let agents: Vec<Option<String>> = sessions
            .iter()
            .map(|(id, _, _)| self.tasks.get(id).map(|task| task.agent.clone()))
            .collect();
        self.persist.flush().await;
        let ids: Vec<String> = sessions.iter().map(|(id, _, _)| id.clone()).collect();
        let history = store_read(self.store.clone(), move |store| {
            ids.iter()
                .map(|id| store.load_recent_session_updates(id, HISTORY_ROWS))
                .collect::<anyhow::Result<Vec<_>>>()
        })
        .await
        .and_then(Result::ok);

        let tree = worktree.as_deref();
        let progress = match history {
            _ if sessions.is_empty() => unavailable("no stage session has started"),
            None => unavailable("session history could not be read"),
            Some(history) => json!({
                "status": "available",
                "sessions": sessions.iter().zip(agents).zip(history)
                    .map(|(((id, stage, current), agent), updates)| json!({
                        "session_id": id,
                        "stage": stage,
                        "agent": agent,
                        "current": current,
                        "output": if updates.is_empty() {
                            unavailable("no history is stored for this session")
                        } else {
                            section(Some(&latest_text(&updates)), tree, PROGRESS, Keep::End)
                        },
                        "recent_tools": recent_tools(&updates, tree),
                    }))
                    .collect::<Vec<_>>(),
            }),
        };
        let report = |pick: fn(&WorkflowRun) -> Option<&str>| match run.as_ref() {
            Some(run) => section(pick(run), tree, REPORT, Keep::Start),
            None => unavailable("the task has no workflow run yet"),
        };
        let mut output = json!({
            "task_id": task_id,
            "progress": progress,
            "reports": {
                "plan": report(|run| run.plan_output.as_deref()),
                "implementer_summary": report(|run| run.last_summary.as_deref()),
                "final": report(|run| run.report.as_deref()),
            },
            "review": review(run.as_ref(), tree),
            "preview": unavailable(
                "Warpforge keeps no preview or evidence registry for a task; produced files are listed under changes",
            ),
        });
        let diff_path = request.diff_path.clone();
        // git runs off the actor loop, as `diff.get` does.
        tokio::spawn(async move {
            let result = changes(worktree, base, diff_path).await.map(|changes| {
                output["changes"] = changes.list;
                if let Some(diff) = changes.diff {
                    output["diff"] = diff;
                }
                output
            });
            let _ = reply.send(result);
        });
    }
}
