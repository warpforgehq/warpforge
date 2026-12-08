use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::Deserialize;

pub const READ: &str = "warpforge:read";
pub const RUN: &str = "warpforge:run";
pub const WORKFLOW: &str = "codex-claude-review";
pub const IMPLEMENTER: &str = "codex";
pub const REVIEWER: &str = "claude";
/// Agents an external task may use, as native agent ids.
pub const AGENTS: [&str; 3] = [IMPLEMENTER, REVIEWER, "opencode"];
/// Agents an external workflow may assign as reviewers.
pub const REVIEWERS: [&str; 2] = [IMPLEMENTER, REVIEWER];
/// Workflows enabled when the config names none: the original pair, its
/// mirror with the roles swapped (a project file, see docs/external-mcp.md),
/// and the built-in loop for one agent implementing and reviewing alone.
pub const DEFAULT_WORKFLOWS: [&str; 3] = [WORKFLOW, "claude-codex-review", "review-loop"];

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub port: u16,
    #[serde(deserialize_with = "url")]
    pub resource: reqwest::Url,
    #[serde(deserialize_with = "url")]
    pub issuer: reqwest::Url,
    #[serde(deserialize_with = "url")]
    pub jwks: reqwest::Url,
    pub owner_subject: String,
    pub oauth_client_id: String,
    pub audience: Option<String>,
    #[serde(default = "default_read_scope")]
    pub read_scope: String,
    #[serde(default = "default_run_scope")]
    pub run_scope: String,
    pub origin: Option<String>,
    pub repository: String,
    pub project: String,
    pub project_path: PathBuf,
    pub base: String,
    /// Native workflow ids `create_task` may select. Absent: `DEFAULT_WORKFLOWS`.
    #[serde(default = "default_workflows")]
    pub workflows: Vec<String>,
}

fn default_workflows() -> Vec<String> {
    DEFAULT_WORKFLOWS.map(String::from).into()
}

fn default_read_scope() -> String {
    READ.into()
}
fn default_run_scope() -> String {
    RUN.into()
}

pub const DISCOVERY: &str = "/.well-known/oauth-protected-resource/mcp";

impl Config {
    pub fn load(path: &Path) -> Result<Self> {
        let config: Self = serde_json::from_slice(&std::fs::read(path)?)
            .context("invalid external MCP configuration")?;
        config.validate()?;
        Ok(config)
    }

    fn validate(&self) -> Result<()> {
        for url in [&self.resource, &self.issuer, &self.jwks] {
            if url.scheme() != "https"
                || !url.username().is_empty()
                || url.password().is_some()
                || url.fragment().is_some()
                || url.query().is_some()
            {
                bail!("external MCP URLs must be HTTPS without credentials, queries or fragments");
            }
        }
        let resource_path = self.resource.path();
        let tunnel_path = resource_path
            .strip_prefix("/v1/mcp/tunnel_")
            .is_some_and(|id| {
                id.len() == 32
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            });
        if (resource_path != "/mcp" && !tunnel_path)
            || self.jwks.origin() != self.issuer.origin()
            || self.port == 0
            || self.owner_subject.is_empty()
            || !atom(&self.oauth_client_id)
            || self.read_scope.is_empty()
            || !self
                .read_scope
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b":-._".contains(&c))
            || self.run_scope.is_empty()
            || !self
                .run_scope
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b":-._".contains(&c))
            || self.run_scope == self.read_scope
            || self
                .audience
                .as_ref()
                .is_some_and(|value| value.is_empty() || value.chars().any(char::is_whitespace))
            || !repo_name(&self.repository)
            || !self.project_path.is_absolute()
            || !atom(&self.base)
            || self.base.starts_with('-')
            || self.base.contains("..")
            || self.base.ends_with(".lock")
            || self.workflows.is_empty()
            || self.workflows.len() > 16
            || !self.workflows.iter().all(|workflow| atom(workflow))
        {
            bail!("invalid external MCP resource, issuer, owner or repository configuration");
        }
        Ok(())
    }

    pub fn metadata_path(&self) -> String {
        format!(
            "/.well-known/oauth-protected-resource{}",
            self.resource.path()
        )
    }

    pub fn metadata_url(&self) -> String {
        let mut url = self.resource.clone();
        url.set_path(&self.metadata_path());
        url.into()
    }
}

pub fn atom(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}

pub fn repo_name(value: &str) -> bool {
    value.split_once('/').is_some_and(|(owner, repo)| {
        atom(owner) && atom(repo) && owner != "." && owner != ".." && repo != "." && repo != ".."
    })
}

pub fn github_remote_matches(url: &str, repository: &str) -> bool {
    let path = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("git@github.com:"))
        .or_else(|| url.strip_prefix("ssh://git@github.com/"));
    path.is_some_and(|path| {
        path.trim_end_matches('/')
            .trim_end_matches(".git")
            .eq_ignore_ascii_case(repository)
    })
}

fn url<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<reqwest::Url, D::Error> {
    let value = String::deserialize(deserializer)?;
    reqwest::Url::parse(&value).map_err(serde::de::Error::custom)
}

/// Leave authentication to the native harnesses and reject ambient overrides
/// that could route these tasks to paid API inference.
pub fn require_subscription_environment() -> Result<()> {
    for name in [
        "GH_TOKEN",
        "GITHUB_TOKEN",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX",
        "CLAUDE_CODE_USE_FOUNDRY",
    ] {
        if std::env::var_os(name).is_some_and(|value| !value.is_empty()) {
            bail!("start external MCP without the {name} provider override");
        }
    }
    Ok(())
}
