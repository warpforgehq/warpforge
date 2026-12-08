//! The tools this listener offers and the scopes each one needs.

use serde_json::{json, Value};

use super::config::{READ, RUN};

pub(super) fn required_scope(tool: &str) -> Option<&'static [&'static str]> {
    Some(match tool {
        "health" | "list_tasks" | "get_task" | "get_task_output" | "get_quotas"
        | "list_backlog_tasks" | "get_backlog_task" | "queue_diagnostics" => &[READ],
        "create_task"
        | "cancel_task"
        | "respond_to_workflow"
        | "respond_to_permission"
        | "send_session_message"
        | "create_backlog_task"
        | "pause_task"
        | "resume_task"
        | "update_backlog_task"
        | "deliver_task" => &[READ, RUN],
        _ => return None,
    })
}

pub(super) fn tools(
    read_scope: &str,
    run_scope: &str,
    workflows: &[String],
    read_only_mode: bool,
) -> Vec<Value> {
    let mut tools = Vec::new();
    let empty = json!({"type": "object", "additionalProperties": false});
    let id = json!({
        "type": "object", "required": ["task_id"],
        "properties": {"task_id": {"type": "string"}}, "additionalProperties": false,
    });
    let item_id = json!({
        "type": "object", "required": ["item_id"],
        "properties": {"item_id": {"type": "string"}}, "additionalProperties": false,
    });
    for (name, description, schema, read_only) in [
        ("health", "Read the Warpforge version and approved repository.", empty.clone(), true),
        ("get_quotas", "Read the native Codex and Claude account limit snapshots. OpenCode local Ollama models do not use cloud quota.", empty.clone(), true),
        ("list_tasks", "List this repository's external Factory tasks.", empty.clone(), true),
        ("get_task", "Read a redacted status snapshot for an external Factory task. `activity` says what it is actually doing (turn_running, waiting_permission, waiting_workflow_response, turn_idle, no_live_session, paused, queued, delivering, finished or unknown); status=running alone does not mean work is progressing. `sessions` lists the running stage's agent sessions with turn_id, queued messages, last activity and pending permission requests.", id.clone(), true),
        ("queue_diagnostics", "Read the native Factory scheduler status for this approved project, including its current hold, per-task wait reasons, settings, daily starts and checkout. Also identifies native paused workflows whose entries remain running and therefore occupy concurrency slots.", empty.clone(), true),
        ("get_task_output", "Read bounded, redacted results of an external task: latest agent output, plan, implementer summary and final report, review findings, and changed files in its worktree with size and time. Set diff_path to one of those files for its bounded diff. Each section is available, empty or unavailable.", json!({
            "type": "object", "additionalProperties": false, "required": ["task_id"],
            "properties": {
                "task_id": {"type": "string"},
                "diff_path": {"type": "string", "maxLength": 1024}
            }
        }), true),
        ("respond_to_permission", "Answer one pending permission request of a running stage session, using session_id, request_id and one of the choices get_task lists. Call only after the owner has seen the request details and decided. allow is a single one-time allow; there is no always-allow. Where only deny is listed, the request cannot be safely allowed from here (see its limitation).", json!({
            "type": "object", "additionalProperties": false,
            "required": ["task_id", "session_id", "request_id", "decision"],
            "properties": {
                "task_id": {"type": "string"},
                "session_id": {"type": "string"},
                "request_id": {"type": "string"},
                "decision": {"enum": ["allow", "deny"]}
            }
        }), false),
        ("send_session_message", "Send the owner's message to a running stage session, naming the session_id and turn_id get_task reports. mode=queue waits behind the running turn; the pipeline may take that turn as the stage result and move on first, and a turn stuck on a permission never ends by itself. mode=send_now is the app's \"send all now\": it cuts only the running turn short and sends everything queued as one turn, keeping the session, task and worktree. Use send_now only when the owner asked to interrupt, with owner_authorized_interrupt=true. Neither mode answers a permission request.", json!({
            "type": "object", "additionalProperties": false,
            "required": ["task_id", "session_id", "turn_id", "mode"],
            "properties": {
                "task_id": {"type": "string"},
                "session_id": {"type": "string"},
                "turn_id": {"type": "string"},
                "mode": {"enum": ["queue", "send_now"]},
                "message": {"type": "string", "maxLength": 16000, "description": "Required for queue. Optional for send_now, which can flush what is already queued."},
                "owner_authorized_interrupt": {"type": "boolean", "default": false}
            }
        }), false),
        ("respond_to_workflow", "Reply to the current native workflow question or decide at its current limit barrier. Requires the barrier_id returned by get_task; decisions are extend, finish or stop.", json!({
            "type": "object", "additionalProperties": false,
            "required": ["task_id", "barrier_id", "action"],
            "properties": {
                "task_id": {"type": "string"},
                "barrier_id": {"type": "string"},
                "action": {"enum": ["reply", "decide"]},
                "decision": {"enum": ["extend", "finish", "stop"]},
                "message": {"type": "string", "maxLength": 16000},
                "rounds": {"type": "integer", "minimum": 1, "maximum": 5},
                "note": {"type": "string", "maxLength": 16000}
            }
        }), false),
        ("cancel_task", "Stop a queued or active external Factory task while preserving its identity.", id.clone(), false),
        ("deliver_task", "Authorize native Draft PR delivery for an existing external Factory workflow. Completed workflows are delivered only from their unchanged, independently approved worktree. Repeating the request is safe.", id, false),
        ("pause_task", "Request a native soft pause for this existing external workflow. It takes effect at the next stage boundary; the current stage finishes its turn.", json!({
            "type": "object", "required": ["task_id"],
            "properties": {"task_id": {"type": "string"}}, "additionalProperties": false,
        }), false),
        ("resume_task", "Resume this existing external workflow from its native paused checkpoint. Keeps the same task and worktree; an optional note is passed to the next stage as guidance.", json!({
            "type": "object", "required": ["task_id"],
            "properties": {
                "task_id": {"type": "string"},
                "note": {"type": "string", "maxLength": 16000}
            }, "additionalProperties": false,
        }), false),
        ("list_backlog_tasks", "List this project's native Backlog items in number order. Optional filters: status, priority, search, page, page_size.", json!({
            "type": "object", "additionalProperties": false,
            "properties": {
                "status": {"enum": super::backlog::STATUSES},
                "priority": {"enum": super::backlog::PRIORITIES},
                "search": {"type": "string", "maxLength": 200},
                "page": {"type": "integer", "minimum": 0},
                "page_size": {"type": "integer", "minimum": 1, "maximum": 100}
            },
        }), true),
        ("get_backlog_task", "Read one native Backlog item of this project.", item_id.clone(), true),
        ("create_backlog_task", "Add an item to this project's native Backlog without starting an agent or Factory task. The title identifies the item: repeating a create with the same title and body returns the existing item (replayed=true); the same title with a different body is rejected. Defaults: status todo, priority none.", json!({
            "type": "object", "additionalProperties": false, "required": ["title"],
            "properties": {
                "title": {"type": "string", "maxLength": 140},
                "body": {"type": "string", "maxLength": 16000},
                "status": {"enum": super::backlog::STATUSES},
                "priority": {"enum": super::backlog::PRIORITIES}
            },
        }), false),
        ("update_backlog_task", "Change the title, body, status or priority of one native Backlog item of this project. Absent fields are left alone. Does not start or stop any agent.", json!({
            "type": "object", "additionalProperties": false, "required": ["item_id"],
            "properties": {
                "item_id": {"type": "string"},
                "title": {"type": "string", "maxLength": 140},
                "body": {"type": "string", "maxLength": 16000},
                "status": {"enum": super::backlog::STATUSES},
                "priority": {"enum": super::backlog::PRIORITIES}
            },
        }), false),
        ("create_task", "Queue a task in native Factory using its configured workflow and worktree. Keep the same operation key on retry. Set authorize_draft=true to request native Draft PR delivery as the configured OAuth owner; delivery defaults off. Set backlog_item_id to run an existing native Backlog item of this project instead: its title and brief come from the item (omit title and instructions), the native lifecycle moves it to in_progress, then waiting once a Draft PR opens, then done when it merges, and back to todo on failure. An item that is in_progress, waiting, done, cancelled or already queued is refused. Without authorize_draft no PR opens and the item stays in_progress after success; set it to todo to run it again. Agents come from the native workflow: implementer is the agent that implements and repairs, reviewer the one that reviews, and the call is refused when the workflow does not run exactly that pair. codex-claude-review: Codex implements, Claude reviews. claude-codex-review: Claude implements, Codex reviews. opencode-codex-review: OpenCode implements and repairs with a local Ollama model, Codex reviews. review-loop with implementer and reviewer both set to one agent: that agent implements and reviews alone. model is the native lead model of the implementer's agent and is refused when that agent does not offer it.", json!({
            "type": "object", "additionalProperties": false,
            "required": ["operation_key", "repository", "base", "workflow", "implementer", "reviewer"],
            "properties": {
                "operation_key": {"type": "string", "maxLength": 128},
                "repository": {"type": "string"}, "base": {"type": "string"},
                "title": {"type": "string", "maxLength": 140, "description": "Required unless backlog_item_id is set."},
                "instructions": {"type": "string", "maxLength": 16000, "description": "Required unless backlog_item_id is set."},
                "workflow": {"enum": workflows},
                "implementer": {"enum": super::config::AGENTS},
                "reviewer": {"enum": super::config::REVIEWERS},
                "model": {"type": "string", "maxLength": 128, "description": "Optional native model of the implementer's agent, as that agent lists it."},
                "authorize_draft": {"type": "boolean", "default": false},
                "backlog_item_id": {"type": "string", "maxLength": 128}
            },
        }), false),
    ] {
        if read_only_mode && !read_only {
            continue;
        }
        let scopes: Vec<_> = required_scope(name).unwrap().iter().map(|scope| {
            match *scope { READ => read_scope, RUN => run_scope, _ => *scope }
        }).collect();
        let security = json!([{"type": "oauth2", "scopes": scopes}]);
        tools.push(json!({
            "name": name, "description": description, "inputSchema": schema,
            "annotations": {"readOnlyHint": read_only, "destructiveHint": !read_only},
            "securitySchemes": security, "_meta": {"securitySchemes": security},
        }));
    }
    tools
}
