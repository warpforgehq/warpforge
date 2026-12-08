//! Tool-call mapping from MCP arguments to native Warpforge commands.

use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::backlog::{
    BacklogItemId, BacklogRequest, CreateBacklogTask, ListBacklogTasks, UpdateBacklogTask,
};
use super::config::Config;
use super::control::{PermissionResponse, ResumeTask, SessionMessage, TaskOutput};
use super::diagnostics;
use super::tasks::{CreateTask, WorkflowResponse};
use crate::daemon::actor::runner::RunnerCommand;
use crate::daemon::{Command, DaemonHandle};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskId {
    task_id: String,
}

pub(super) async fn call(
    config: std::sync::Arc<Config>,
    handle: DaemonHandle,
    tool: &str,
    args: &Value,
) -> Result<Value, String> {
    let id = || -> Result<String, String> {
        let request: TaskId =
            serde_json::from_value(args.clone()).map_err(|_| "provide a task_id")?;
        super::config::atom(&request.task_id)
            .then_some(request.task_id)
            .ok_or_else(|| "invalid task_id".into())
    };
    if tool == "queue_diagnostics" {
        if !args.is_null() && args.as_object().is_none_or(|object| !object.is_empty()) {
            return Err("queue_diagnostics takes no arguments".into());
        }
        return diagnostics::queue_diagnostics(&handle, &config).await;
    }
    let (reply, result) = oneshot::channel();
    let command = match tool {
        "health" => {
            return Ok(json!({
                "status": "ok", "version": env!("CARGO_PKG_VERSION"), "repository": config.repository,
            }))
        }
        "get_quotas" => {
            let accounts = handle.list_agent_limits(false).await;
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
            request.validate(&config)?;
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
        "respond_to_workflow" => {
            let request: WorkflowResponse = serde_json::from_value(args.clone())
                .map_err(|_| "invalid workflow response arguments")?;
            request.validate()?;
            RunnerCommand::ExternalWorkflowResponse {
                config,
                request,
                reply,
            }
        }
        "respond_to_permission" => {
            let request: PermissionResponse = serde_json::from_value(args.clone())
                .map_err(|_| "invalid permission response arguments")?;
            request.validate()?;
            RunnerCommand::ExternalPermission {
                config,
                request,
                reply,
            }
        }
        "send_session_message" => {
            let request: SessionMessage = serde_json::from_value(args.clone())
                .map_err(|_| "invalid session message arguments")?;
            request.validate()?;
            RunnerCommand::ExternalMessage {
                config,
                request,
                reply,
            }
        }
        "get_task_output" => {
            let request: TaskOutput =
                serde_json::from_value(args.clone()).map_err(|_| "invalid output arguments")?;
            request.validate()?;
            RunnerCommand::ExternalOutput {
                config,
                request,
                reply,
            }
        }
        "cancel_task" => RunnerCommand::ExternalCancel {
            config,
            task_id: id()?,
            reply,
        },
        "deliver_task" => RunnerCommand::ExternalAuthorizeDelivery {
            config,
            task_id: id()?,
            reply,
        },
        "pause_task" => RunnerCommand::ExternalPause {
            config,
            task_id: id()?,
            reply,
        },
        "resume_task" => {
            let request: ResumeTask =
                serde_json::from_value(args.clone()).map_err(|_| "invalid resume arguments")?;
            request.validate()?;
            RunnerCommand::ExternalResume {
                config,
                request,
                reply,
            }
        }
        "create_backlog_task"
        | "list_backlog_tasks"
        | "get_backlog_task"
        | "update_backlog_task" => {
            let args = if args.is_null() {
                json!({})
            } else {
                args.clone()
            };
            const INVALID: &str = "invalid backlog arguments";
            let request = match tool {
                "create_backlog_task" => BacklogRequest::Create(
                    serde_json::from_value::<CreateBacklogTask>(args).map_err(|_| INVALID)?,
                ),
                "list_backlog_tasks" => BacklogRequest::List(
                    serde_json::from_value::<ListBacklogTasks>(args).map_err(|_| INVALID)?,
                ),
                "get_backlog_task" => BacklogRequest::Get(
                    serde_json::from_value::<BacklogItemId>(args).map_err(|_| INVALID)?,
                ),
                _ => BacklogRequest::Update(
                    serde_json::from_value::<UpdateBacklogTask>(args).map_err(|_| INVALID)?,
                ),
            };
            RunnerCommand::ExternalBacklog {
                config,
                request: Box::new(request),
                reply,
            }
        }
        _ => return Err("unknown tool".into()),
    };
    handle.send(Command::Runner(command)).await;
    result
        .await
        .map_err(|_| "Warpforge stopped before replying")?
}
