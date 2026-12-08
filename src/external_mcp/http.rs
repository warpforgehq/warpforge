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
use tokio::sync::Semaphore;

use super::auth::Auth;
use super::catalog::{required_scope, tools};
use super::config::{Config, DISCOVERY, READ, RUN};
use crate::daemon::DaemonHandle;

struct Server {
    config: Arc<Config>,
    auth: Auth,
    handle: DaemonHandle,
    read_only: bool,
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
            read_only: false,
        }),
    )
    .await
}

async fn serve_state(listener: TcpListener, state: Arc<Server>) -> anyhow::Result<()> {
    let concurrency = Arc::new(Semaphore::new(32));
    loop {
        let permit = concurrency.clone().acquire_owned().await?;
        let (socket, _) = match listener.accept().await {
            Ok(connection) => connection,
            Err(error) => {
                eprintln!("external MCP listener accept failed: {error}");
                tokio::time::sleep(Duration::from_millis(250)).await;
                continue;
            }
        };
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
            && (matches!(path, DISCOVERY | "/.well-known/oauth-protected-resource")
                || path == self.config.metadata_path())
        {
            return respond(
                StatusCode::OK,
                json!({
                    "resource": self.config.resource.as_str(),
                    "authorization_servers": [self.config.issuer.as_str()],
                    "scopes_supported": [self.config.read_scope.as_str(), self.config.run_scope.as_str()],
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
            return self.challenge(StatusCode::UNAUTHORIZED, &self.config.read_scope, None);
        };
        let Some(scopes) = self.auth.verify(&self.config, token).await else {
            return self.challenge(
                StatusCode::UNAUTHORIZED,
                &self.config.read_scope,
                Some("invalid_token"),
            );
        };
        if !scopes.contains(&self.config.read_scope) {
            return self.challenge(
                StatusCode::FORBIDDEN,
                &self.config.read_scope,
                Some("insufficient_scope"),
            );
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
            "tools/list" => {
                json!({ "tools": tools(&self.config.read_scope, &self.config.run_scope, &self.config.workflows, self.read_only) })
            }
            "tools/call" => {
                let Some(tool) = message.params["name"].as_str() else {
                    return respond(StatusCode::OK, rpc_error(id, -32602, "Missing tool name"));
                };
                let params = &message.params["arguments"];
                let Some(required) = required_scope(tool) else {
                    return respond(StatusCode::OK, rpc_error(id, -32602, "Unknown tool"));
                };
                let required: Vec<_> = required
                    .iter()
                    .map(|scope| match *scope {
                        READ => self.config.read_scope.as_str(),
                        RUN => self.config.run_scope.as_str(),
                        _ => *scope,
                    })
                    .collect();
                if (self.read_only && required.len() > 1)
                    || !required.iter().all(|scope| scopes.contains(*scope))
                {
                    let required = required.join(" ");
                    return self.challenge(
                        StatusCode::FORBIDDEN,
                        &required,
                        Some("insufficient_scope"),
                    );
                }
                match super::tool_call::call(self.config.clone(), self.handle.clone(), tool, params)
                    .await
                {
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

#[cfg(test)]
#[path = "http_tests/mod.rs"]
mod tests;
