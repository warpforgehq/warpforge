//! Which session a bridge serves. The daemon's `WARPFORGE_SESSION_*` variables
//! outrank an entry's `WF_*`: the agent may have started a same-named entry
//! from its own config (ADR 0018).

use anyhow::{anyhow, Result};

pub(crate) const SESSION_TASK: &str = "WARPFORGE_SESSION_TASK";
pub(crate) const SESSION_PROJECT: &str = "WARPFORGE_SESSION_PROJECT";
pub(crate) const SESSION_MODE: &str = "WARPFORGE_SESSION_MODE";
pub(crate) const SESSION_KIND: &str = "WARPFORGE_SESSION_KIND";

/// Set when Claude Code's Remote Control spawner starts a child. A Claude
/// Code that inherits it drops every stdio server passed over ACP.
pub(crate) const REMOTE_CONTROL_CARRIER: &str = "CLAUDE_CODE_BRIDGE_MCP_CARRIER";

/// Drop the session identity a daemon inherits when it is started from inside
/// an agent session, before it spawns anything that would pass it on.
pub(crate) fn forget_inherited_session() {
    for name in [
        SESSION_TASK,
        SESSION_PROJECT,
        SESSION_MODE,
        SESSION_KIND,
        REMOTE_CONTROL_CARRIER,
    ] {
        std::env::remove_var(name);
    }
}

/// Which tool set a session's bridge serves, as `WF_MODE` spells it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BridgeMode {
    Single,
    Orchestrator,
    /// May consult an advisor but not delegate: a chat, or a task created with
    /// an advisor.
    Advised,
    /// An advisor's own session: read-only tools only.
    Advisor,
    /// A Smith's thread: read-only tools plus the ones it coordinates with.
    Thread,
    /// A Smith's work session: a single session that may also `start_work`.
    Work,
    /// An orchestrator lead run as a Smith: every orchestrator tool and
    /// `start_work` (ADR 0027 invariant 16).
    SmithOrchestrator,
}

impl BridgeMode {
    /// The `WF_MODE` value.
    /// @returns the mode's name
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            BridgeMode::Single => "single",
            BridgeMode::Orchestrator => "orchestrator",
            BridgeMode::Advised => "advised",
            BridgeMode::Advisor => "advisor",
            BridgeMode::Thread => "thread",
            BridgeMode::Work => "work",
            BridgeMode::SmithOrchestrator => "smith-orchestrator",
        }
    }

    /// @returns whether the session gets the orchestrator tools
    pub(crate) fn is_orchestrator(self) -> bool {
        matches!(
            self,
            BridgeMode::Orchestrator | BridgeMode::SmithOrchestrator
        )
    }

    /// @returns whether the session may call `start_work`
    pub(crate) fn may_start_work(self) -> bool {
        matches!(
            self,
            BridgeMode::Thread | BridgeMode::Work | BridgeMode::SmithOrchestrator
        )
    }

    /// @returns whether the session may call `ask_advisor`
    pub(crate) fn may_consult(self) -> bool {
        self.is_orchestrator() || self == BridgeMode::Advised
    }

    fn parse(value: Option<&str>) -> Self {
        match value {
            Some("orchestrator") => BridgeMode::Orchestrator,
            Some("advised") => BridgeMode::Advised,
            Some("advisor") => BridgeMode::Advisor,
            Some("thread") => BridgeMode::Thread,
            Some("work") => BridgeMode::Work,
            Some("smith-orchestrator") => BridgeMode::SmithOrchestrator,
            _ => BridgeMode::Single,
        }
    }
}

#[derive(Debug, PartialEq)]
pub(crate) struct Identity {
    /// The inbox owner and parent of spawned sub-agents.
    pub(crate) parent_task: String,
    /// `None` leaves the project to the working directory.
    pub(crate) project: Option<String>,
    pub(crate) is_orchestrator: bool,
    pub(crate) mode: BridgeMode,
    /// Whether the identity came from the launching session.
    pub(crate) from_session: bool,
    /// The session is a chat: it has no project and must not reach one.
    pub(crate) chat: bool,
}

/// Resolve the identity from environment variables.
/// @param var reads one variable; `None` when it is unset
/// @returns the identity, or an error for an orchestrator without a task
pub(crate) fn resolve(var: impl Fn(&str) -> Option<String>) -> Result<Identity> {
    let non_empty = |name: &str| var(name).filter(|value| !value.trim().is_empty());
    if let Some(task) = non_empty(SESSION_TASK) {
        let mode = BridgeMode::parse(var(SESSION_MODE).as_deref());
        return Ok(Identity {
            parent_task: task,
            project: non_empty(SESSION_PROJECT),
            is_orchestrator: mode.is_orchestrator(),
            mode,
            from_session: true,
            chat: var(SESSION_KIND).as_deref() == Some(crate::mcp::chat::CHAT),
        });
    }
    // A legacy daemon sets `WF_ORCH_TASK` but not `WF_MODE`; treat that as an
    // orchestrator session so the old env still yields the orchestrator tools.
    let mode = var("WF_MODE");
    let is_orchestrator = BridgeMode::parse(mode.as_deref()).is_orchestrator()
        || (mode.is_none() && var("WF_ORCH_TASK").is_some());
    let parent_task = var("WF_TASK").or_else(|| var("WF_ORCH_TASK"));
    if is_orchestrator && parent_task.is_none() {
        return Err(anyhow!(
            "WF_TASK not set — an orchestrator bridge is spawned by the daemon"
        ));
    }
    Ok(Identity {
        parent_task: parent_task.unwrap_or_default(),
        project: var("WF_PROJECT")
            .or_else(|| var("WF_ORCH_PROJECT"))
            .filter(|project| !project.trim().is_empty()),
        is_orchestrator,
        mode: match BridgeMode::parse(mode.as_deref()) {
            parsed if parsed.is_orchestrator() => parsed,
            _ if is_orchestrator => BridgeMode::Orchestrator,
            parsed => parsed,
        },
        from_session: false,
        chat: var("WF_KIND").as_deref() == Some(crate::mcp::chat::CHAT),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resolve_from(vars: &[(&str, &str)]) -> Result<Identity> {
        resolve(|name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.to_string())
        })
    }

    #[test]
    fn a_smith_orchestrator_is_an_orchestrator_on_either_path() {
        let session = resolve_from(&[
            (SESSION_TASK, "t_lead"),
            (SESSION_MODE, "smith-orchestrator"),
        ])
        .unwrap();
        assert_eq!(session.mode, BridgeMode::SmithOrchestrator);
        assert!(session.is_orchestrator);
        let legacy =
            resolve_from(&[("WF_TASK", "t_lead"), ("WF_MODE", "smith-orchestrator")]).unwrap();
        assert_eq!(legacy.mode, BridgeMode::SmithOrchestrator);
        assert!(legacy.is_orchestrator);
    }

    #[test]
    fn the_session_outranks_a_same_named_entry_from_the_agents_own_config() {
        let identity = resolve_from(&[
            ("WF_TASK", "policy-probe"),
            ("WF_PROJECT", "warpforge"),
            ("WF_MODE", "single"),
            (SESSION_TASK, "t_orch"),
            (SESSION_PROJECT, "demo"),
            (SESSION_MODE, "orchestrator"),
        ])
        .unwrap();
        assert_eq!(
            identity,
            Identity {
                parent_task: "t_orch".into(),
                project: Some("demo".into()),
                is_orchestrator: true,
                mode: BridgeMode::Orchestrator,
                from_session: true,
                chat: false,
            }
        );
    }

    #[test]
    fn a_single_session_stays_single_whatever_the_entry_says() {
        let identity = resolve_from(&[
            ("WF_MODE", "orchestrator"),
            ("WF_TASK", "t_other"),
            (SESSION_TASK, "t_child"),
            (SESSION_MODE, "single"),
        ])
        .unwrap();
        assert_eq!(identity.parent_task, "t_child");
        assert!(!identity.is_orchestrator);
        assert_eq!(identity.project, None);
    }

    #[test]
    fn outside_a_session_the_entry_decides() {
        let identity = resolve_from(&[("WF_TASK", "t_1"), ("WF_MODE", "orchestrator")]).unwrap();
        assert!(identity.is_orchestrator && !identity.from_session);
        assert_eq!(identity.parent_task, "t_1");

        let legacy = resolve_from(&[("WF_ORCH_TASK", "t_2"), ("WF_ORCH_PROJECT", "p")]).unwrap();
        assert!(legacy.is_orchestrator);
        assert_eq!(legacy.project.as_deref(), Some("p"));

        let global = resolve_from(&[]).unwrap();
        assert!(!global.is_orchestrator);
        assert_eq!(global.project, None);
    }

    #[test]
    fn the_advisor_modes_travel_with_the_session() {
        let advised = resolve_from(&[(SESSION_TASK, "t_exec"), (SESSION_MODE, "advised")]).unwrap();
        assert_eq!(advised.mode, BridgeMode::Advised);
        assert!(!advised.is_orchestrator);
        let advisor = resolve_from(&[
            ("WF_MODE", "advised"),
            (SESSION_TASK, "t_adv"),
            (SESSION_MODE, "advisor"),
        ])
        .unwrap();
        assert_eq!(advisor.mode, BridgeMode::Advisor);
    }

    #[test]
    fn a_chat_is_marked_by_the_session_or_the_entry() {
        let session = resolve_from(&[(SESSION_TASK, "t_chat"), (SESSION_KIND, "chat")]).unwrap();
        assert!(session.chat);
        assert!(
            resolve_from(&[("WF_TASK", "t_chat"), ("WF_KIND", "chat")])
                .unwrap()
                .chat
        );
        assert!(!resolve_from(&[(SESSION_TASK, "t_task")]).unwrap().chat);
    }

    #[test]
    fn an_orchestrator_needs_a_task() {
        assert!(resolve_from(&[("WF_MODE", "orchestrator")]).is_err());
    }
}
