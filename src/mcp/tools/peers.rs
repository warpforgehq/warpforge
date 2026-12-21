//! The peer tools every session but an advisor gets (ADR 0026): who else is
//! working here, a way to reach them, and a note saying what this session does.

use serde_json::{json, Value};

pub(super) fn defs() -> Vec<Value> {
    vec![
        json!({
            "name": "list_agents",
            "description": "List other Warpforge sessions across harnesses by task title, status \
                and activity note, plus channels you can post to. Peers work in this project. \
                Orchestrators also see their children. For child workflows, workflowRun shows \
                the stage, review round and pending questions or decisions. Use message_agent \
                only for sessions with a chat, not workflow pipelines.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {
                        "type": "string",
                        "description": "Optional project name for the sub-agents. Defaults to this session's project."
                    }
                }
            }
        }),
        json!({
            "name": "message_agent",
            "description": "Send a message to another Warpforge session (any harness), named by \
                the task id list_agents gives. A sub-agent you spawned gets it as a follow-up \
                in its own session, with its history, and its result reaches your inbox \
                (read_inbox); a workflow you started that has ended continues as a session of \
                its own, in the run's checkout. A peer gets it as its next turn — a busy peer when it is free, \
                an idle one when it is next resumed — and may reply with message_agent. \
                task_id \"team\" posts to the \
                project's team channel instead: it wakes nobody, and every peer reads it with \
                its next prompt; a peer the post @mentions (by title or task id) is also sent it \
                as a direct message. \"#name\" posts to a named channel you are a member of \
                (list_agents lists them; \"#general\" is the team channel); only the user \
                creates channels and adds members. The daemon limits how often sessions message each other; a \
                refusal names the rule — do not retry it.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": {
                        "type": "string",
                        "description": "The session's task id from list_agents or spawn_agent, \"team\" for the team channel, or \"#name\" for a named channel."
                    },
                    "message": {
                        "type": "string",
                        "description": "What to say, at most 4,000 characters."
                    }
                },
                "required": ["task_id", "message"]
            }
        }),
        json!({
            "name": "set_status_note",
            "description": "Say in one short line what this session is working on, so the other \
                Warpforge sessions in this project see it in list_agents. Empty text clears \
                it. Update it when your focus changes; it is not kept across a restart.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": {
                        "type": "string",
                        "description": "The note, about 200 characters at most."
                    }
                },
                "required": ["text"]
            }
        }),
    ]
}
