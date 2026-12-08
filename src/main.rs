mod agent;
mod bootstrap;
mod config;
mod config_local;
mod daemon;
mod external_mcp;
mod mcp;
#[allow(dead_code)]
mod orchestration;
#[allow(dead_code)]
mod policies;
mod portforward;
mod ports;
mod registry;
mod runtime_path;
mod service;
#[cfg(unix)]
mod signal;
mod workflow_config;
mod worktree_config;

use anyhow::Result;
use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(
    name = "warpforge",
    about = "Workspace orchestrator with embedded agent terminals",
    arg_required_else_help = true
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Run the daemon: owns all state, serves the local WebSocket API for
    /// clients (desktop app). Publishes ~/.warpforge/daemon.json.
    Daemon {
        /// Bind a fixed local port with no auth token, so a browser (vite dev,
        /// no Tauri) can connect. For development only.
        #[arg(long)]
        dev: bool,
        /// Marks a daemon bundled and launched by the desktop application.
        /// Only such a daemon accepts an in-app update handoff.
        #[arg(long, value_enum, default_value_t = DaemonOwnerArg::External)]
        owner: DaemonOwnerArg,
        /// PID of the launching desktop app, supplied even if it exits before we start.
        #[arg(long, hide = true)]
        desktop_parent_pid: Option<u32>,
        /// Opt in to an owner-scoped loopback MCP listener using this JSON configuration.
        #[arg(long, conflicts_with = "dev")]
        external_mcp: Option<std::path::PathBuf>,
    },
    /// (internal) MCP server bridging an orchestrator agent to the daemon.
    /// Spawned by the daemon via an orchestrator session's mcpServers config,
    /// not meant to be run by hand.
    #[command(name = "__mcp-orchestrator", hide = true)]
    McpOrchestrator,
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum DaemonOwnerArg {
    Desktop,
    External,
}

impl From<DaemonOwnerArg> for warpforge_protocol::DaemonOwner {
    fn from(value: DaemonOwnerArg) -> Self {
        match value {
            DaemonOwnerArg::Desktop => Self::Desktop,
            DaemonOwnerArg::External => Self::External,
        }
    }
}

fn main() -> Result<()> {
    match Cli::parse().command {
        Commands::Daemon {
            dev,
            owner,
            desktop_parent_pid,
            external_mcp,
        } => {
            #[cfg(unix)]
            let parent = matches!(owner, DaemonOwnerArg::Desktop)
                .then(|| desktop_parent_pid.unwrap_or_else(daemon::server::current_parent));
            #[cfg(not(unix))]
            let parent = desktop_parent_pid;
            #[cfg(unix)]
            if parent.is_some_and(|pid| pid <= 1 || pid != daemon::server::current_parent()) {
                return Ok(());
            }

            mcp::identity::forget_inherited_session();
            runtime_path::initialize(
                matches!(owner, DaemonOwnerArg::Desktop) && !cfg!(debug_assertions),
            );
            #[cfg(unix)]
            if parent.is_some_and(|pid| pid != daemon::server::current_parent()) {
                return Ok(());
            }

            let mcp_config = external_mcp
                .as_deref()
                .map(external_mcp::Config::load)
                .transpose()?;
            anyhow::ensure!(
                mcp_config.is_none() || matches!(owner, DaemonOwnerArg::External),
                "external MCP requires an externally started daemon"
            );
            if external_mcp.is_some() {
                external_mcp::config::require_subscription_environment()?;
            }
            runtime()?.block_on(async {
                let (store, mcp) = match mcp_config {
                    Some(config) => {
                        let listener = tokio::net::TcpListener::bind((
                            std::net::Ipv4Addr::LOCALHOST,
                            config.port,
                        ))
                        .await?;
                        (Some(daemon::Store::open()?), Some((listener, config)))
                    }
                    None => (daemon::Store::open().ok(), None),
                };
                let projects = registry::list_projects().unwrap_or_default();
                let handle = daemon::Daemon::spawn(projects, store);
                if let Some((listener, config)) = mcp {
                    let http_handle = handle.clone();
                    let http = tokio::spawn(async move {
                        if let Err(error) = external_mcp::serve(listener, config, http_handle).await
                        {
                            eprintln!("external MCP server stopped: {error}");
                        }
                    });
                    let result = daemon::server::serve(handle, dev, owner.into(), parent).await;
                    http.abort();
                    result
                } else {
                    daemon::server::serve(handle, dev, owner.into(), parent).await
                }
            })
        }
        Commands::McpOrchestrator => runtime()?.block_on(mcp::run()),
    }
}

fn runtime() -> std::io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
}
