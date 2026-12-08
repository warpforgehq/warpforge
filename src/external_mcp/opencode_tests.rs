use super::{config, tasks::CreateTask};
use crate::daemon::acp::model_fits;
use warpforge_protocol::{AgentConfig, ConfigChoice, ConfigOption};

const MODEL: &str = "ollama/qwen4:35b-a3b";

#[test]
fn the_opencode_workflow_pins_the_agent_pair_and_two_review_rounds() {
    let (spec, _) = crate::workflow_config::parse_workflow(
        "opencode-codex-review",
        include_str!("../../docs/external-mcp-workflows/opencode-codex-review.yaml"),
    );
    let spec = spec.expect("native OpenCode workflow parses");
    assert_eq!(spec.review.max_rounds, 2);
    assert_eq!(spec.implement.agent.as_deref(), Some("opencode"));
    assert_eq!(spec.fix.agent.as_deref(), Some("opencode"));
    assert_eq!(spec.review.reviewers.len(), 1);
    assert_eq!(spec.review.reviewers[0].agent.as_deref(), Some("codex"));

    let request = CreateTask {
        operation_key: "qwen4-pilot".into(),
        repository: "owner/repo".into(),
        base: "main".into(),
        title: "Validate local model routing".into(),
        instructions: "Make a bounded change and verify it.".into(),
        workflow: "opencode-codex-review".into(),
        implementer: "opencode".into(),
        reviewer: "codex".into(),
        authorize_draft: false,
        backlog_item_id: None,
        model: Some(MODEL.into()),
    };
    request.check_workflow(&spec).unwrap();
}

#[test]
fn the_external_model_validator_accepts_discovered_ollama_models_only() {
    let agent = AgentConfig {
        id: "opencode".into(),
        display_name: "OpenCode".into(),
        acp_command: "opencode acp".into(),
        enabled: true,
        models: vec![ConfigOption {
            id: "model".into(),
            name: "Model".into(),
            category: Some("model".into()),
            current_value: MODEL.into(),
            options: [MODEL, "ollama/qwen3-coder:30b"]
                .map(|value| ConfigChoice {
                    value: value.into(),
                    name: value.into(),
                })
                .into(),
        }],
        last_model: None,
    };
    assert!(model_fits(std::slice::from_ref(&agent), "opencode", MODEL));
    assert!(!model_fits(
        &[agent],
        "opencode",
        "ollama/model-that-was-not-discovered"
    ));
    assert_eq!(config::AGENTS, ["codex", "claude", "opencode"]);
    assert_eq!(config::REVIEWERS, ["codex", "claude"]);
}

#[test]
fn the_mcp_catalog_exposes_opencode_when_the_owner_enables_its_workflow() {
    let enabled = vec!["opencode-codex-review".to_string()];
    let tools = super::catalog::tools(config::READ, config::RUN, &enabled, false);
    let create = tools
        .iter()
        .find(|tool| tool["name"] == "create_task")
        .unwrap();
    let properties = &create["inputSchema"]["properties"];
    assert_eq!(properties["workflow"]["enum"], serde_json::json!(enabled));
    assert_eq!(
        properties["implementer"]["enum"],
        serde_json::json!(["codex", "claude", "opencode"])
    );
    assert_eq!(
        properties["reviewer"]["enum"],
        serde_json::json!(["codex", "claude"])
    );
}
