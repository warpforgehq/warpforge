use serde_json::{json, Value};

pub(super) fn defs() -> Vec<Value> {
    vec![
        json!({
        "name": "list_runtime",
             "description": "List the project's dev services and port-forwards with their \
                live status and allocated ports. Use this to discover what is running \
                (names, ports, URLs) before reading logs or restarting a service. Each \
                service's `checkout` names the working tree it runs from: services run \
                from the project root, so a restart rebuilds that tree, not a task's \
                worktree. A service with a `portWarning` is up but ignores its allocated \
                port (`listening` lists the ports that actually answer): its allocatedPort is a \
                dead port, so use one of `listening` or fix the command to honour $PORT. Each entry's logSeq is a log cursor you can pass as `after` to \
                read_service_logs / read_portforward_logs. A `localConfigError` means the \
                user's personal workspace.local.yaml is broken and being ignored, so the \
                listing shows the shared config only.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {
                        "type": "string",
                        "description": "Optional project name. Defaults to the current project."
                    }
                }
            }
        }),
        log_reader(
            "read_service_logs",
            "Read retained stdout and stderr to diagnose failures or inspect requests.",
            "service",
            "Service name from list_runtime.",
        ),
        log_reader(
            "read_portforward_logs",
            "Read a port-forward's retained log lines.",
            "name",
            "Port-forward name from list_runtime.",
        ),
        json!({
            "name": "service_start",
            "description": "Start a dev service (async; returns immediately, the service \
                starts in the background). If it is already running this is a no-op. \
                Read its progress with read_service_logs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {
                        "type": "string",
                        "description": "Optional project name. Defaults to the current project."
                    },
                    "service": {
                        "type": "string",
                        "description": "Service name as declared in .warpforge.yaml."
                    }
                },
                "required": ["service"]
            }
        }),
        json!({
            "name": "service_stop",
            "description": "Stop a dev service (async; returns immediately).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {
                        "type": "string",
                        "description": "Optional project name. Defaults to the current project."
                    },
                    "service": {
                        "type": "string",
                        "description": "Service name as declared in .warpforge.yaml."
                    }
                },
                "required": ["service"]
            }
        }),
        json!({
            "name": "service_restart",
            "description": "Restart a dev service (async; returns immediately). Use when \
                a service crashed or you changed its config and want a clean start. \
                Read its progress with read_service_logs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {
                        "type": "string",
                        "description": "Optional project name. Defaults to the current project."
                    },
                    "service": {
                        "type": "string",
                        "description": "Service name as declared in .warpforge.yaml."
                    }
                },
                "required": ["service"]
            }
        }),
        json!({
            "name": "portforward_start",
            "description": "Start a port-forward (async; returns immediately).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {
                        "type": "string",
                        "description": "Optional project name. Defaults to the current project."
                    },
                    "name": {
                        "type": "string",
                        "description": "Port-forward name as declared in .warpforge.yaml."
                    }
                },
                "required": ["name"]
            }
        }),
        json!({
            "name": "portforward_stop",
            "description": "Stop a port-forward (async; returns immediately).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": {
                        "type": "string",
                        "description": "Optional project name. Defaults to the current project."
                    },
                    "name": {
                        "type": "string",
                        "description": "Port-forward name as declared in .warpforge.yaml."
                    }
                },
                "required": ["name"]
            }
        }),
    ]
}

fn log_reader(name: &str, description: &str, key: &str, key_description: &str) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {
                    "type": "string",
                    "description": "Optional project name. Defaults to the current project."
                },
                (key): { "type": "string", "description": key_description },
                "after": {
                    "type": "integer",
                    "description": "Inclusive sequence number. Use the cursor printed in the last response or logSeq from list_runtime to read new lines. Defaults to 0."
                },
                "before": {
                    "type": "integer",
                    "description": "Optional upper sequence bound: return only lines with seq < before. With `after` it reads an exact seq range, such as one a user attached to the chat."
                },
                "limit": {
                    "type": "integer",
                    "description": "Maximum number of lines to return (newest kept). Defaults to 100."
                },
                "filter": {
                    "type": "string",
                    "description": "Optional case-insensitive substring. Runs over the whole retained buffer, then the newest `limit` matching lines are kept (grep | tail)."
                },
                "context": {
                    "type": "integer",
                    "description": "Include N lines of surrounding context before and after each filter match (like grep -C). Ignored when no filter is given. Defaults to 0."
                },
                "timestamps": {
                    "type": "boolean",
                    "description": "Prepend a UTC timestamp to each line (like kubectl --timestamps). Defaults to true. Set false to return raw lines."
                }
            },
            "required": [key]
        }
    })
}
