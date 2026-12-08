use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use warpforge_protocol as wire;

use crate::workflow_config::WorkflowSpec;

use super::{format, Finding, FindingsSource, RunState, StageKind, StageRecord, Verdict};

// ─── The run ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowRun {
    pub parent_id: String,
    pub project: String,
    pub spec: WorkflowSpec,
    /// Lead agent / model picked in the New Task dialog — the fallback for
    /// every stage that doesn't override them.
    pub lead_agent: String,
    pub lead_model: Option<String>,
    pub state: RunState,
    /// 1-based review round; 0 until the first review starts.
    pub round: u32,
    /// Extra rounds granted by `workflow.decide { extend }`.
    pub extra_rounds: u32,
    /// Set by `workflow.pause` while a stage is running; takes effect at the
    /// next stage barrier.
    pub pause_requested: bool,
    /// Free-text from resume/decide, delivered to the next spawned stage as a
    /// "User guidance" block and then cleared.
    pub pending_guidance: Option<String>,
    pub plan_output: Option<String>,
    /// Final text of the last implement/fix session.
    pub last_summary: Option<String>,
    #[serde(default)]
    pub commit_subject: Option<String>,
    /// SHA-256 of the exact delivery candidate at the final successful review.
    /// Missing on older runs, which cannot be safely delivered after the fact.
    #[serde(default)]
    pub reviewed_digest: Option<String>,
    pub last_verdict: Option<Verdict>,
    /// Findings of the latest review round that still need fixing.
    #[serde(default)]
    pub open_findings: Vec<Finding>,
    /// Low-severity findings accumulated for the final summary only.
    #[serde(default)]
    pub deferred_findings: Vec<Finding>,
    /// child task id → reviewer index, while a review stage is in flight.
    #[serde(default)]
    pub review_pending: HashMap<String, usize>,
    /// (reviewer index, verdict, findings) collected this round.
    #[serde(default)]
    pub review_collected: Vec<(usize, Verdict, Vec<Finding>)>,
    /// child task id → verdict re-ask count.
    #[serde(default)]
    pub reasked: HashMap<String, u8>,
    /// child task id → stage kind, for routing TurnEnded (single-child stages).
    #[serde(default)]
    pub active_children: HashMap<String, StageKind>,
    /// reviewer index → child task id of the previous review round. With
    /// `review.reask: same_session` the next round follows up in these
    /// sessions instead of spawning fresh ones.
    #[serde(default)]
    pub prior_review_children: HashMap<usize, String>,
    #[serde(default)]
    pub history: Vec<StageRecord>,
    /// Attachments from the New Task dialog, delivered to the first stage.
    #[serde(default)]
    pub attachments: Vec<wire::PromptAttachment>,
    /// Whether stage sessions get the project's runtime-context preamble, as
    /// picked in the New Task dialog.
    #[serde(default)]
    pub include_runtime_context: bool,
    /// Non-model session config picks from the dialog (reasoning effort, mode),
    /// applied to every stage session.
    #[serde(default)]
    pub config_overrides: HashMap<String, String>,
    /// Counter behind [`WorkflowRun::next_barrier_id`]. Persisted so ids stay
    /// unique across a restart.
    #[serde(default)]
    barrier_seq: u32,
    /// Failed verifications in a row since the last pass.
    #[serde(default)]
    pub verify_failures: u32,
    /// Verify attempts granted by `workflow.decide { extend }` at a verify
    /// barrier.
    #[serde(default)]
    pub verify_extra: u32,
    /// What the last failed verification found; kept apart from
    /// `open_findings` so a verify failure never erases the review findings
    /// the next review round must re-check.
    #[serde(default)]
    pub verify_findings: Vec<Finding>,
    /// Which findings the next fix stage repairs.
    #[serde(default)]
    pub findings_source: FindingsSource,
    /// Fingerprint of the working copy when the current fix started; tells
    /// whether the fix changed the code the last verification saw.
    #[serde(default)]
    pub fix_base: Option<u64>,
    /// Every verify stage run, oldest first.
    #[serde(default)]
    pub verifications: Vec<wire::WorkflowVerification>,
    /// The final summary, set when the run ends.
    #[serde(default)]
    pub report: Option<String>,
}

impl WorkflowRun {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        parent_id: String,
        project: String,
        spec: WorkflowSpec,
        lead_agent: String,
        lead_model: Option<String>,
        attachments: Vec<wire::PromptAttachment>,
        include_runtime_context: bool,
        config_overrides: HashMap<String, String>,
    ) -> Self {
        Self {
            parent_id,
            project,
            spec,
            lead_agent,
            lead_model,
            state: RunState::Running {
                stage: StageKind::Implement, // set properly by the first spawn
            },
            round: 0,
            extra_rounds: 0,
            pause_requested: false,
            pending_guidance: None,
            plan_output: None,
            last_summary: None,
            commit_subject: None,
            reviewed_digest: None,
            last_verdict: None,
            open_findings: Vec::new(),
            deferred_findings: Vec::new(),
            review_pending: HashMap::new(),
            review_collected: Vec::new(),
            prior_review_children: HashMap::new(),
            reasked: HashMap::new(),
            active_children: HashMap::new(),
            history: Vec::new(),
            attachments: Vec::new(),
            include_runtime_context,
            config_overrides,
            barrier_seq: 0,
            verify_failures: 0,
            verify_extra: 0,
            verify_findings: Vec::new(),
            findings_source: FindingsSource::Review,
            fix_base: None,
            verifications: Vec::new(),
            report: None,
        }
        .with_attachments(attachments)
    }

    fn with_attachments(mut self, attachments: Vec<wire::PromptAttachment>) -> Self {
        self.attachments = attachments;
        self
    }

    pub fn first_stage(&self) -> StageKind {
        if self.spec.plan.is_some() {
            StageKind::Plan
        } else {
            StageKind::Implement
        }
    }

    pub fn effective_max_rounds(&self) -> u32 {
        self.spec.review.max_rounds + self.extra_rounds
    }

    pub fn is_active(&self) -> bool {
        !matches!(self.state, RunState::Done | RunState::Failed)
    }

    /// Agent + model for a stage, applying the fallback chain:
    /// stage override → (fix falls back to implement) → lead agent/model.
    /// A model is inherited only by a stage on the same agent.
    pub fn stage_agent(
        &self,
        kind: StageKind,
        reviewer: Option<usize>,
    ) -> (String, Option<String>) {
        fn inherit(
            agent: Option<&String>,
            model: Option<&String>,
            from: (String, Option<String>),
        ) -> (String, Option<String>) {
            match agent {
                Some(agent) if *agent != from.0 => (agent.clone(), model.cloned()),
                _ => (from.0, model.cloned().or(from.1)),
            }
        }
        let lead = (self.lead_agent.clone(), self.lead_model.clone());
        let implement = &self.spec.implement;
        match kind {
            StageKind::Plan => {
                let s = self.spec.plan.as_ref();
                inherit(
                    s.and_then(|s| s.agent.as_ref()),
                    s.and_then(|s| s.model.as_ref()),
                    lead,
                )
            }
            StageKind::Implement => {
                inherit(implement.agent.as_ref(), implement.model.as_ref(), lead)
            }
            StageKind::Fix => inherit(
                self.spec.fix.agent.as_ref(),
                self.spec.fix.model.as_ref(),
                inherit(implement.agent.as_ref(), implement.model.as_ref(), lead),
            ),
            StageKind::Review => {
                let r = reviewer.and_then(|i| self.spec.review.reviewers.get(i));
                inherit(
                    r.and_then(|r| r.agent.as_ref()),
                    r.and_then(|r| r.model.as_ref()),
                    lead,
                )
            }
            StageKind::Verify => {
                let v = self.spec.verify.as_ref();
                inherit(
                    v.and_then(|v| v.agent.as_ref()),
                    v.and_then(|v| v.model.as_ref()),
                    lead,
                )
            }
        }
    }

    pub fn reviewer_label(&self, index: usize) -> String {
        let total = self.spec.review.reviewers.len();
        let (agent, _) = self.stage_agent(StageKind::Review, Some(index));
        if total == 1 {
            format!("reviewer ({agent})")
        } else {
            format!("reviewer {}/{total} ({agent})", index + 1)
        }
    }

    pub fn record_stage(&mut self, kind: StageKind, task_id: &str, agent: &str, label: String) {
        self.history.push(StageRecord {
            kind,
            task_id: task_id.to_string(),
            agent: agent.to_string(),
            label,
            status: wire::OrchNodeStatus::Running,
        });
    }

    pub fn set_record_status(&mut self, task_id: &str, status: wire::OrchNodeStatus) {
        if let Some(rec) = self.history.iter_mut().rev().find(|r| r.task_id == task_id) {
            rec.status = status;
        }
    }

    /// Take the pending guidance (it is delivered to exactly one stage).
    pub fn take_guidance(&mut self) -> Option<String> {
        self.pending_guidance.take()
    }

    /// Mint a stable id for the barrier the run is about to park on. The id is
    /// echoed by `workflow.reply` / `workflow.decide` so an answer meant for an
    /// earlier question cannot land on a later one (first-writer-wins).
    /// @returns the new id, `<parent task id>:<sequence>`
    pub fn next_barrier_id(&mut self) -> String {
        self.barrier_seq += 1;
        format!("{}:{}", self.parent_id, self.barrier_seq)
    }

    /// Every stage child this run ever spawned. Completed stages keep their
    /// sessions alive during the run (same-session re-review needs them), so
    /// final cleanup must sweep this full set, not just `active_children`.
    pub fn all_children(&self) -> std::collections::HashSet<String> {
        self.history
            .iter()
            .map(|record| record.task_id.clone())
            .chain(self.active_children.keys().cloned())
            .collect()
    }

    // ── Wire projections ──

    pub fn wire_info(&self) -> wire::WorkflowRunInfo {
        let (stage, waiting) = match &self.state {
            RunState::Running { stage } => (stage.wire(), None),
            RunState::AwaitingReply {
                stage,
                question,
                barrier_id,
                ..
            } => (
                stage.wire(),
                Some(wire::WorkflowWaiting {
                    kind: wire::WorkflowWaitKind::Question,
                    stage: Some(stage.wire()),
                    question: Some(question.clone()),
                    barrier_id: (!barrier_id.is_empty()).then(|| barrier_id.clone()),
                    pause_reason: None,
                }),
            ),
            RunState::AwaitingLimitDecision { barrier_id } => (
                wire::WorkflowStage::Review,
                Some(wire::WorkflowWaiting {
                    kind: wire::WorkflowWaitKind::Limit,
                    stage: Some(wire::WorkflowStage::Review),
                    question: Some(format::summarize_findings(&self.open_findings)),
                    barrier_id: (!barrier_id.is_empty()).then(|| barrier_id.clone()),
                    pause_reason: None,
                }),
            ),
            RunState::AwaitingVerifyDecision {
                barrier_id,
                blocked,
            } => (
                wire::WorkflowStage::Verify,
                Some(wire::WorkflowWaiting {
                    kind: wire::WorkflowWaitKind::Limit,
                    stage: Some(wire::WorkflowStage::Verify),
                    question: Some(self.verify_barrier_summary(*blocked)),
                    barrier_id: (!barrier_id.is_empty()).then(|| barrier_id.clone()),
                    pause_reason: None,
                }),
            ),
            RunState::Paused {
                next,
                reason,
                detail,
            } => (
                next.wire(),
                Some(wire::WorkflowWaiting {
                    kind: wire::WorkflowWaitKind::Paused,
                    stage: Some(next.wire()),
                    question: (!detail.is_empty()).then(|| detail.clone()),
                    barrier_id: None,
                    pause_reason: Some(*reason),
                }),
            ),
            RunState::Done => (wire::WorkflowStage::Done, None),
            RunState::Failed => (wire::WorkflowStage::Failed, None),
        };
        wire::WorkflowRunInfo {
            workflow_id: self.spec.id.clone(),
            workflow_name: self.spec.name.clone(),
            stage,
            round: self.round,
            max_rounds: self.effective_max_rounds(),
            verdict: self.last_verdict.map(Verdict::wire),
            waiting,
            pause_requested: self.pause_requested,
            verifications: self.verifications.clone(),
            report: self.report.clone(),
        }
    }

    /// The one-line reason shown at a verify barrier.
    fn verify_barrier_summary(&self, blocked: bool) -> String {
        let reason = self
            .verifications
            .last()
            .map(|v| v.summary.trim().to_string())
            .filter(|s| !s.is_empty());
        match (blocked, reason) {
            (true, Some(reason)) => format!("verification could not run: {reason}"),
            (true, None) => "verification could not run".to_string(),
            (false, _) => format!(
                "verification failed {} time(s) in a row — {}",
                self.verify_failures,
                format::summarize_findings(&self.verify_findings)
            ),
        }
    }

    pub fn graph_info(&self) -> wire::OrchGraphInfo {
        wire::OrchGraphInfo {
            id: self.parent_id.clone(),
            goal: self.spec.name.clone(),
            nodes: self
                .history
                .iter()
                .map(|rec| wire::OrchNodeInfo {
                    id: rec.label.clone(),
                    kind: rec.kind.node_kind(),
                    agent: rec.agent.clone(),
                    status: rec.status,
                    task_id: Some(rec.task_id.clone()),
                    result: None,
                })
                .collect(),
        }
    }
}
