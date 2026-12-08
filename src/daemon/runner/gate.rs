use warpforge_protocol as wire;

use crate::daemon::limits::gate::MODEL_SCOPED_WINDOWS;
use crate::workflow_config::WorkflowSpec;

pub(crate) const DAY_SECS: i64 = 24 * 3600;

/// What a project's runner is already doing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Slots {
    /// Dispatched entries whose pull request is not open yet, and one whose
    /// project checkout is being prepared.
    pub in_flight: u32,
    /// Entries whose draft pull request waits for review.
    pub open_prs: u32,
    /// Items started in the last 24 hours.
    pub dispatched_today: u32,
}

/// Why the Factory must not start another task now, judged from its settings
/// and what it is already doing.
/// @param settings the project's Factory settings
/// @param slots what the Factory holds right now
/// @param oldest_today when the oldest start of the last 24 hours happened
/// @returns the wait, or `None` when a task may start
pub(crate) fn slot_refusal(
    settings: &wire::RunnerSettings,
    slots: Slots,
    oldest_today: Option<i64>,
) -> Option<wire::RunnerWait> {
    if slots.in_flight >= settings.max_concurrent {
        return Some(wire::RunnerWait::Slots {
            in_use: slots.in_flight,
            limit: settings.max_concurrent,
        });
    }
    if slots.open_prs >= settings.max_open_prs {
        return Some(wire::RunnerWait::OpenPrs {
            open: slots.open_prs,
            limit: settings.max_open_prs,
        });
    }
    if slots.dispatched_today >= settings.max_per_day {
        return Some(wire::RunnerWait::Daily {
            started: slots.dispatched_today,
            limit: settings.max_per_day,
            next_at: oldest_today.map(|at| at + DAY_SECS),
        });
    }
    None
}

/// Every agent a pipeline of `spec` may start, each once.
/// @param spec the workflow the item runs through
/// @param lead the lead agent, for every stage the workflow does not pin
/// @returns agent names in stage order
pub(crate) fn pipeline_agents(spec: &WorkflowSpec, lead: &str) -> Vec<String> {
    let pinned = [
        spec.plan.as_ref().and_then(|s| s.agent.clone()),
        spec.implement.agent.clone(),
        spec.fix
            .agent
            .clone()
            .or_else(|| spec.implement.agent.clone()),
    ];
    let reviewers = spec.review.reviewers.iter().map(|r| r.agent.clone());
    let mut agents: Vec<String> = Vec::new();
    let plan_runs = spec.plan.is_some();
    for (index, agent) in pinned.into_iter().enumerate() {
        if index == 0 && !plan_runs {
            continue;
        }
        push_unique(&mut agents, agent.unwrap_or_else(|| lead.to_string()));
    }
    if let Some(verify) = spec.verify.as_ref() {
        push_unique(
            &mut agents,
            verify.agent.clone().unwrap_or_else(|| lead.to_string()),
        );
    }
    for agent in reviewers {
        push_unique(&mut agents, agent.unwrap_or_else(|| lead.to_string()));
    }
    agents
}

/// Agent/model selections for every runnable stage, following the workflow's
/// native fallback rules. Keeping models beside agents is necessary for
/// provider-specific quota gates.
pub(crate) fn pipeline_stages(
    spec: &WorkflowSpec,
    lead_agent: &str,
    lead_model: Option<&str>,
) -> Vec<(String, Option<String>)> {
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

    let lead = (lead_agent.to_string(), lead_model.map(str::to_string));
    let implement = inherit(
        spec.implement.agent.as_ref(),
        spec.implement.model.as_ref(),
        lead.clone(),
    );
    let fix = inherit(
        spec.fix.agent.as_ref(),
        spec.fix.model.as_ref(),
        inherit(
            spec.implement.agent.as_ref(),
            spec.implement.model.as_ref(),
            lead.clone(),
        ),
    );
    let mut stages = Vec::new();
    if let Some(plan) = &spec.plan {
        stages.push(inherit(
            plan.agent.as_ref(),
            plan.model.as_ref(),
            lead.clone(),
        ));
    }
    stages.push(implement);
    stages.push(fix);
    if let Some(verify) = &spec.verify {
        stages.push(inherit(
            verify.agent.as_ref(),
            verify.model.as_ref(),
            lead.clone(),
        ));
    }
    stages.extend(spec.review.reviewers.iter().map(|reviewer| {
        inherit(
            reviewer.agent.as_ref(),
            reviewer.model.as_ref(),
            lead.clone(),
        )
    }));
    stages
}

/// Local Ollama inference does not spend the OpenCode hosted account quota.
/// Keep every other pipeline agent, including cloud reviewers, quota-gated.
pub(crate) fn quota_agent<'a>(agent_id: &'a str, model: Option<&str>) -> Option<&'a str> {
    let local_ollama =
        agent_id == "opencode" && model.is_some_and(|model| model.starts_with("ollama/"));
    (!local_ollama).then_some(agent_id)
}

fn push_unique(agents: &mut Vec<String>, agent: String) {
    if !agents.contains(&agent) {
        agents.push(agent);
    }
}

/// Why a new task must wait for quota on `agent_id`'s active account: a
/// window that has not reset yet is above `pct` percent used, or full. A
/// throttled or missing snapshot allows the task (ADR 0019 invariant 1).
/// @param limits the daemon's quota snapshot
/// @param agent_id registry id of the agent
/// @param now current unix time in seconds
/// @param pct the headroom threshold, in percent
/// @returns the wait, or `None` to allow the task
pub(crate) fn headroom_refusal(
    limits: &[wire::AgentAccountLimits],
    agent_id: &str,
    now: i64,
    pct: u32,
) -> Option<wire::RunnerWait> {
    let row = limits
        .iter()
        .find(|row| row.agent_id == agent_id && row.active)?;
    let window = row
        .windows
        .iter()
        .filter(|w| {
            !MODEL_SCOPED_WINDOWS.contains(&w.id.as_str())
                && (w.used_percent > f64::from(pct) || w.used_percent >= 100.0)
                && w.resets_at.is_none_or(|at| at > now)
        })
        .max_by_key(|w| w.resets_at.unwrap_or(i64::MAX))?;
    Some(wire::RunnerWait::Quota {
        agent: agent_id.to_string(),
        account: Some(row.label.clone()).filter(|l| !l.is_empty()),
        window: Some(window.label.clone()),
        used_pct: Some(window.used_percent.round().clamp(0.0, 999.0) as u32),
        limit_pct: Some(pct),
        resets_at: window.resets_at,
    })
}
