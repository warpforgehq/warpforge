use crate::daemon::actor::prompt::{ORCHESTRATOR_SYSTEM, RUNTIME_MCP_SYSTEM, VISUALS_SYSTEM};

pub(super) fn orchestrator(agents: &[String], workflows: &[String]) -> String {
    let mut lead = ORCHESTRATOR_SYSTEM.to_owned();
    for (label, choices) in [
        ("Agents you can pass to spawn_agent", agents),
        ("Workflows you can pass to spawn_workflow", workflows),
    ] {
        if !choices.is_empty() {
            lead.push_str(&format!("\n\n{label}: {}.", choices.join(", ")));
        }
    }
    lead.push_str("\n\n");
    lead
}

pub(super) fn shared() -> String {
    format!("{RUNTIME_MCP_SYSTEM}\n\n{VISUALS_SYSTEM}\n\n")
}

/// Export the same startup text and project tools to the offline eval fixture.
/// This test never starts a daemon, an agent or a model request.
#[cfg(test)]
#[test]
#[ignore = "invoked by bench/orchestration/run.py"]
fn export_orchestration_eval() {
    use serde_json::json;

    let lead = orchestrator(
        &["claude".into(), "codex".into(), "opencode".into()],
        &["review-loop".into(), "plan-review-loop".into()],
    );
    let project = |is_lead: bool| {
        let mut tools = crate::mcp::tool_defs(is_lead);
        tools
            .as_array_mut()
            .unwrap()
            .extend(crate::mcp::browser_tool_defs());
        if is_lead {
            let advisor = crate::mcp::advisor_tool_defs();
            tools.as_array_mut().unwrap().extend(advisor);
        }
        json!({
            "prefix": if is_lead { format!("{lead}{}", shared()) } else { shared() },
            "tools": tools,
        })
    };
    let fixture = json!({
        "single": project(false),
        "orchestrator": project(true),
        "blocks": {
            "ORCHESTRATOR_SYSTEM": ORCHESTRATOR_SYSTEM,
            "RUNTIME_MCP_SYSTEM": RUNTIME_MCP_SYSTEM,
        }
    });
    let path = std::env::var_os("WF_EVAL_FIXTURE").expect("WF_EVAL_FIXTURE");
    std::fs::write(path, serde_json::to_vec(&fixture).unwrap()).unwrap();
}
