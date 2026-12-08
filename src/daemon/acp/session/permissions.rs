use std::collections::HashMap;

use serde_json::{json, Value};

use crate::daemon::acp::pretty_mcp_tool_label;

use super::Session;

/// What a `session/request_permission` said it would do. The in-app prompt
/// shows it on the tool's own row; an owner answering from outside the app
/// needs it to know what a one-time allow would let happen.
#[derive(Debug, Clone, Default)]
pub(crate) struct PermissionFacts {
    /// ACP tool kind, empty when the request named none.
    pub(crate) kind: String,
    /// The tool call's own title.
    pub(crate) title: String,
    /// `toolCall.rawInput`, as the agent sent it.
    pub(crate) input: Option<Value>,
    /// Text the request attached, and the paths it named.
    pub(crate) text: Option<String>,
    pub(crate) locations: Vec<String>,
    /// The agent marked this as approval of a single MCP tool call.
    pub(crate) mcp_tool_approval: bool,
    /// How many one-time allow options were offered. A permission grant offers
    /// more than one, and "allow" would then pick for the owner.
    pub(crate) allow_once_options: usize,
}

pub(crate) fn permission_facts(params: &Value) -> PermissionFacts {
    let call = params.get("toolCall");
    let field = |name: &str| call.and_then(|call| call.get(name));
    let text = field("content").and_then(Value::as_array).map(|blocks| {
        blocks
            .iter()
            .filter_map(|block| {
                block
                    .pointer("/content/text")
                    .or_else(|| block.get("text"))
                    .and_then(Value::as_str)
            })
            .collect::<Vec<_>>()
            .join("\n")
    });
    let string = |name: &str| {
        field(name)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    PermissionFacts {
        kind: string("kind"),
        title: string("title"),
        input: field("rawInput").filter(|input| !input.is_null()).cloned(),
        text: text.filter(|text| !text.is_empty()),
        locations: field("locations")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|location| location.get("path").and_then(Value::as_str))
            .map(str::to_string)
            .collect(),
        mcp_tool_approval: params
            .pointer("/_meta/is_mcp_tool_approval")
            .and_then(Value::as_bool)
            == Some(true),
        allow_once_options: params
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|option| option.get("kind").and_then(Value::as_str) == Some("allow_once"))
            .count(),
    }
}

pub(super) struct PendingPerm {
    /// The agent's original JSON-RPC request id, needed to reply.
    pub(super) agent_id: Value,
    /// Client outcome label ("allow" / "allow_always" / "deny") -> ACP optionId.
    pub(super) options: HashMap<String, String>,
}

pub(super) fn answer(session: &Session, request_id: String, outcome: String) {
    if let Some(p) = session.perms.lock().unwrap().remove(&request_id) {
        let result = match p.options.get(&outcome) {
            Some(opt) => {
                json!({ "outcome": { "outcome": "selected", "optionId": opt } })
            }
            None => json!({ "outcome": { "outcome": "cancelled" } }),
        };
        let _ = session
            .out_tx
            .send(json!({"jsonrpc":"2.0","id":p.agent_id,"result":result}).to_string());
    }
}

/// Turn ACP permission options into the client-facing outcome labels plus a
/// label→optionId map for replying. ACP option `kind`s
/// (allow_once/allow_always/reject_once/reject_always) collapse to our three
/// outcomes.
pub(crate) fn parse_permission(
    params: &Value,
) -> (String, Vec<String>, HashMap<String, String>, Option<String>) {
    let title = params
        .get("toolCall")
        .and_then(|t| t.get("title"))
        .and_then(|t| t.as_str())
        .unwrap_or("Permission request");
    // The tool call being gated. Carrying it through lets the UI put the
    // prompt on that tool's own row rather than in a card beside it — the two
    // are one event, and the titles differ (the prompt shows the tool's title,
    // the row shows the command), so nothing downstream can rejoin them.
    let tool_call_id = params
        .get("toolCall")
        .and_then(|t| t.get("toolCallId"))
        .and_then(|t| t.as_str())
        .map(str::to_string);
    // Prettify an MCP tool title (mcp__server__tool or warpforge_tool) for the
    // permission line too; pretty_mcp_tool_label leaves non-MCP titles as-is.
    let title = pretty_mcp_tool_label(title);

    let mut map: HashMap<String, String> = HashMap::new();
    if let Some(opts) = params.get("options").and_then(|o| o.as_array()) {
        for opt in opts {
            let option_id = opt.get("optionId").and_then(|v| v.as_str()).unwrap_or("");
            let kind = opt.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            let label = match kind {
                "allow_once" => "allow",
                "allow_always" => "allow_always",
                "reject_once" | "reject_always" => "deny",
                _ => continue,
            };
            map.entry(label.to_string())
                .or_insert_with(|| option_id.to_string());
        }
    }

    // Present in a stable, sensible order.
    let mut options = Vec::new();
    for label in ["allow", "allow_always", "deny"] {
        if map.contains_key(label) {
            options.push(label.to_string());
        }
    }
    (title, options, map, tool_call_id)
}
