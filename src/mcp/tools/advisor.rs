use serde_json::{json, Value};

/// What an advisor's own session may call: everything that reads, nothing
/// that starts, stops, stores or acts. Rendering a page only adds to the
/// caller's own chat, so it counts as read-only.
pub(crate) const READ_ONLY_TOOLS: &[&str] = &[
    "list_runtime",
    "read_service_logs",
    "read_portforward_logs",
    "memory_search",
    "memory_list",
    "memory_stats",
    "memory_edges",
    "automation_list",
    "automation_get",
    "automation_runs",
    "render_html",
    "render_preview",
];

/// What a Smith's thread may call besides the read-only tools: it talks,
/// records and puts work on the board, and never edits code (ADR 0027).
pub(crate) const THREAD_TOOLS: &[&str] = &[
    "list_agents",
    "message_agent",
    "set_status_note",
    "memory_store",
    "create_backlog_task",
    "update_backlog_task",
    "list_backlog_tasks",
    "get_backlog_task",
    "start_work",
];

pub(super) fn defs() -> Vec<Value> {
    vec![json!({
        "name": "ask_advisor",
        "description": "Get advice from a second agent with a read-only view of this \
            checkout, uncommitted changes included. Call it when the user asks for a second opinion \
            or another agent's view (\"ask Codex what it thinks\"). Each \
            question spends quota, so don't call it unasked unless this task was set up with \
            an advisor. It already sees the task's goal, the messages since your last question \
            and the changed files, and it remembers its earlier advice. Blocks until it \
            answers; if the reply says the advisor is still working, call again with \
            wait: true. At most three questions per turn.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "question": {
                    "type": "string",
                    "description": "The question itself: what you are deciding or stuck on, and what you need back."
                },
                "context": {
                    "type": "string",
                    "description": "Optional: what you tried, the error, the options you are weighing."
                },
                "agent": {
                    "type": "string",
                    "description": "Only when the user names one, e.g. claude, codex, opencode. Default: the current advisor, or your own agent and model on the first question. A different agent starts without the earlier advice."
                },
                "model": {
                    "type": "string",
                    "description": "Only when the user names one: a model id of that agent. An unknown id is refused with the valid ones."
                },
                "wait": {
                    "type": "boolean",
                    "description": "Keep waiting for the answer to your pending question instead of asking a new one."
                }
            }
        }
    })]
}
