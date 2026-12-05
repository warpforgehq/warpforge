use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, ORIGIN, WWW_AUTHENTICATE};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Semaphore};

use super::auth::Auth;
use super::config::{Config, DELIVER, DISCOVERY, READ, RUN};
use super::tasks::CreateTask;
use crate::daemon::actor::runner::RunnerCommand;
use crate::daemon::{Command, DaemonHandle};

struct Server {
    config: Arc<Config>,
    auth: Auth,
    handle: DaemonHandle,
}

const LATEST: &str = "2025-11-25";
const PROTOCOLS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26"];
const MAX_BODY_BYTES: usize = 64 * 1024;

type Reply = Response<Full<Bytes>>;

pub async fn serve(
    listener: TcpListener,
    config: Config,
    handle: DaemonHandle,
) -> anyhow::Result<()> {
    serve_state(
        listener,
        Arc::new(Server {
            config: Arc::new(config),
            auth: Auth::new()?,
            handle,
        }),
    )
    .await
}

async fn serve_state(listener: TcpListener, state: Arc<Server>) -> anyhow::Result<()> {
    let concurrency = Arc::new(Semaphore::new(32));
    loop {
        let permit = concurrency.clone().acquire_owned().await?;
        let (socket, _) = listener.accept().await?;
        let state = state.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let service = service_fn(|request| async {
                Ok::<_, std::convert::Infallible>(state.request(request).await)
            });
            let conn = hyper::server::conn::http1::Builder::new()
                .timer(hyper_util::rt::TokioTimer::new())
                .header_read_timeout(Duration::from_secs(8))
                .keep_alive(false)
                .serve_connection(hyper_util::rt::TokioIo::new(socket), service);
            let _ = tokio::time::timeout(Duration::from_secs(35), conn).await;
        });
    }
}

impl Server {
    async fn request(&self, req: Request<Incoming>) -> Reply {
        if req.headers().get(ORIGIN).is_some_and(|origin| {
            origin.to_str().ok().filter(|origin| *origin != "null") != self.config.origin.as_deref()
                || self.config.origin.is_none()
        }) {
            return empty(StatusCode::FORBIDDEN);
        }
        let path = req.uri().path();
        if req.method() == Method::GET
            && matches!(path, DISCOVERY | "/.well-known/oauth-protected-resource")
        {
            return respond(
                StatusCode::OK,
                json!({
                    "resource": self.config.resource.as_str(),
                    "authorization_servers": [self.config.issuer.as_str()],
                    "scopes_supported": [READ, RUN, DELIVER],
                    "bearer_methods_supported": ["header"],
                }),
            );
        }
        if path != "/mcp" {
            return empty(StatusCode::NOT_FOUND);
        }
        let token = req
            .headers()
            .get(AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| {
                let (scheme, token) = value.split_once(' ')?;
                scheme.eq_ignore_ascii_case("bearer").then_some(token)
            });
        let Some(token) = token else {
            return self.challenge(StatusCode::UNAUTHORIZED, READ, None);
        };
        let Some(scopes) = self.auth.verify(&self.config, token).await else {
            return self.challenge(StatusCode::UNAUTHORIZED, READ, Some("invalid_token"));
        };
        if !scopes.contains(READ) {
            return self.challenge(StatusCode::FORBIDDEN, READ, Some("insufficient_scope"));
        }
        if req.method() != Method::POST {
            let mut response = empty(StatusCode::METHOD_NOT_ALLOWED);
            response
                .headers_mut()
                .insert(hyper::header::ALLOW, "POST".parse().unwrap());
            return response;
        }
        if req
            .headers()
            .get("mcp-protocol-version")
            .is_some_and(|version| {
                version
                    .to_str()
                    .ok()
                    .is_none_or(|version| !PROTOCOLS.contains(&version))
            })
        {
            return empty(StatusCode::BAD_REQUEST);
        }
        let json_content = req
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| {
                v.split(';')
                    .next()
                    .is_some_and(|media| media.trim() == "application/json")
            });
        if !json_content {
            return empty(StatusCode::UNSUPPORTED_MEDIA_TYPE);
        }
        let accepts_json = req
            .headers()
            .get(ACCEPT)
            .and_then(|v| v.to_str().ok())
            .is_none_or(|v| {
                v.split(',')
                    .any(|item| matches!(item.trim(), "application/json" | "*/*"))
            });
        if !accepts_json {
            return empty(StatusCode::NOT_ACCEPTABLE);
        }
        let body = match tokio::time::timeout(
            Duration::from_secs(8),
            Limited::new(req.into_body(), MAX_BODY_BYTES).collect(),
        )
        .await
        {
            Ok(Ok(body)) => body.to_bytes(),
            Ok(Err(_)) => return empty(StatusCode::PAYLOAD_TOO_LARGE),
            Err(_) => return empty(StatusCode::REQUEST_TIMEOUT),
        };
        let message = match serde_json::from_slice::<Message>(&body) {
            Ok(message) if message.jsonrpc == "2.0" => message,
            _ => {
                return respond(
                    StatusCode::BAD_REQUEST,
                    rpc_error(Value::Null, -32600, "Invalid request"),
                )
            }
        };
        if message.id.is_null() {
            return empty(StatusCode::ACCEPTED);
        }
        if !message.id.is_string() && !message.id.is_number() {
            return respond(
                StatusCode::BAD_REQUEST,
                rpc_error(Value::Null, -32600, "Invalid request id"),
            );
        }
        self.dispatch(message, &scopes).await
    }

    async fn dispatch(&self, message: Message, scopes: &HashSet<String>) -> Reply {
        let id = message.id;
        let result = match message.method.as_str() {
            "initialize" => {
                let version = message.params["protocolVersion"]
                    .as_str()
                    .filter(|v| PROTOCOLS.contains(v))
                    .unwrap_or(LATEST);
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "warpforge", "version": env!("CARGO_PKG_VERSION") },
                })
            }
            "ping" => json!({}),
            "tools/list" => json!({ "tools": tools() }),
            "tools/call" => {
                let Some(tool) = message.params["name"].as_str() else {
                    return respond(StatusCode::OK, rpc_error(id, -32602, "Missing tool name"));
                };
                let params = &message.params["arguments"];
                let Some(required) = required_scope(tool, params) else {
                    return respond(StatusCode::OK, rpc_error(id, -32602, "Unknown tool"));
                };
                if !required.iter().all(|scope| scopes.contains(*scope)) {
                    return self.challenge(
                        StatusCode::FORBIDDEN,
                        &required.join(" "),
                        Some("insufficient_scope"),
                    );
                }
                match self.call(tool, params).await {
                    Ok(value) => json!({
                        "content": [{"type": "text", "text": value.to_string()}],
                        "structuredContent": value,
                    }),
                    Err(error) => {
                        json!({"isError": true, "content": [{"type": "text", "text": error}]})
                    }
                }
            }
            _ => return respond(StatusCode::OK, rpc_error(id, -32601, "Method not found")),
        };
        respond(
            StatusCode::OK,
            json!({"jsonrpc": "2.0", "id": id, "result": result}),
        )
    }

    async fn call(&self, tool: &str, args: &Value) -> Result<Value, String> {
        let id = || -> Result<String, String> {
            let request: TaskId =
                serde_json::from_value(args.clone()).map_err(|_| "provide a task_id")?;
            super::config::atom(&request.task_id)
                .then_some(request.task_id)
                .ok_or_else(|| "invalid task_id".into())
        };
        let (reply, result) = oneshot::channel();
        let config = self.config.clone();
        let command = match tool {
            "health" => {
                return Ok(json!({
                    "status": "ok", "version": env!("CARGO_PKG_VERSION"), "repository": config.repository,
                }))
            }
            "get_quotas" => {
                let accounts = self.handle.list_agent_limits(false).await;
                let providers: Vec<_> = [super::config::IMPLEMENTER, super::config::REVIEWER]
                    .into_iter().map(|provider| {
                        let limits: Vec<_> = accounts.iter().filter(|limit| limit.agent_id == provider)
                            .map(|limit| json!({
                                "active": limit.active, "plan": limit.plan, "windows": limit.windows,
                                "source": limit.source, "fetched_at": limit.fetched_at,
                                "cache_status": if limit.error.is_some() && !limit.windows.is_empty() {
                                        "snapshot_with_provider_error"
                                    } else {
                                        "daemon_snapshot"
                                    },
                                    "error": limit.error.as_deref().map(super::verify::redact),
                                "exhausted": (!limit.windows.is_empty()).then_some(limit.exhausted)
                            })).collect();
                        json!({
                            "provider": provider,
                            "error": limits.is_empty().then_some("no quota snapshot is available; check subscription sign-in"),
                            "accounts": limits,
                        })
                    }).collect();
                return Ok(json!({"providers": providers}));
            }
            "create_task" => {
                let request: CreateTask =
                    serde_json::from_value(args.clone()).map_err(|_| "invalid task arguments")?;
                RunnerCommand::ExternalCreate {
                    config,
                    request: Box::new(request),
                    reply,
                }
            }
            "list_tasks" => RunnerCommand::ExternalList { config, reply },
            "get_task" => RunnerCommand::ExternalGet {
                config,
                task_id: id()?,
                reply,
            },
            "cancel_task" => RunnerCommand::ExternalCancel {
                config,
                task_id: id()?,
                reply,
            },
            _ => return Err("unknown tool".into()),
        };
        self.handle.send(Command::Runner(command)).await;
        result
            .await
            .map_err(|_| "Warpforge stopped before replying")?
    }

    fn challenge(&self, status: StatusCode, scope: &str, error: Option<&str>) -> Reply {
        let mut response = empty(status);
        let mut challenge = format!(
            "Bearer resource_metadata=\"{}\", scope=\"{scope}\"",
            self.config.metadata_url()
        );
        if let Some(error) = error {
            challenge.push_str(&format!(", error=\"{error}\""));
        }
        if let Ok(value) = challenge.parse() {
            response.headers_mut().insert(WWW_AUTHENTICATE, value);
        }
        response
    }
}

#[derive(Deserialize)]
struct Message {
    jsonrpc: String,
    #[serde(default)]
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskId {
    task_id: String,
}

fn empty(status: StatusCode) -> Reply {
    Response::builder()
        .status(status)
        .header("Cache-Control", "no-store")
        .body(Full::default())
        .unwrap()
}

fn respond(status: StatusCode, value: Value) -> Reply {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json")
        .header("Cache-Control", "no-store")
        .body(Full::new(Bytes::from(value.to_string())))
        .unwrap()
}

fn rpc_error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

fn required_scope(tool: &str, args: &Value) -> Option<&'static [&'static str]> {
    Some(match tool {
        "health" | "list_tasks" | "get_task" | "get_quotas" => &[READ],
        "create_task" if args["authorize_draft"] == true => &[READ, RUN, DELIVER],
        "create_task" | "cancel_task" => &[READ, RUN],
        _ => return None,
    })
}

fn tools() -> Vec<Value> {
    let mut tools = Vec::new();
    let empty = json!({"type": "object", "additionalProperties": false});
    let id = json!({
        "type": "object", "required": ["task_id"],
        "properties": {"task_id": {"type": "string"}}, "additionalProperties": false,
    });
    for (name, description, schema, read_only) in [
        ("health", "Read the Warpforge version and approved repository.", empty.clone(), true),
        ("get_quotas", "Read the native Codex and Claude account limit snapshots.", empty.clone(), true),
        ("list_tasks", "List this repository's external Factory tasks.", empty, true),
        ("get_task", "Read progress, verification and Draft PR delivery for an external Factory task.", id.clone(), true),
        ("cancel_task", "Stop a queued or active external Factory task while preserving its identity.", id, false),
        ("create_task", "Queue a locally authorized task. Keep the same operation key on retry. Enable draft delivery only after the owner explicitly approves this task.", json!({
            "type": "object", "additionalProperties": false,
            "required": ["operation_key", "repository", "base", "title", "instructions", "workflow", "implementer", "reviewer", "authorize_draft"],
            "properties": {
                "operation_key": {"type": "string", "maxLength": 128},
                "repository": {"type": "string"}, "base": {"type": "string"},
                "title": {"type": "string", "maxLength": 140},
                "instructions": {"type": "string", "maxLength": 16000},
                "workflow": {"enum": [super::config::WORKFLOW]},
                "implementer": {"enum": [super::config::IMPLEMENTER]},
                "reviewer": {"enum": [super::config::REVIEWER]},
                "authorize_draft": {"type": "boolean"}
            },
        }), false),
    ] {
        let scopes = if name == "create_task" { &[READ, RUN, DELIVER][..] } else { required_scope(name, &Value::Null).unwrap() };
        let security = json!([{"type": "oauth2", "scopes": scopes}]);
        tools.push(json!({
            "name": name, "description": description, "inputSchema": schema,
            "annotations": {"readOnlyHint": read_only, "destructiveHint": !read_only},
            "securitySchemes": security, "_meta": {"securitySchemes": security},
        }));
    }
    tools
}

#[cfg(test)]
#[path = "http_tests.rs"]
mod tests;
