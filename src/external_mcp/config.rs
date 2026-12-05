use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::Deserialize;

pub const READ: &str = "warpforge:read";
pub const RUN: &str = "warpforge:run";
pub const DELIVER: &str = "warpforge:deliver";
pub const WORKFLOW: &str = "review-loop";
pub const IMPLEMENTER: &str = "codex";
pub const REVIEWER: &str = "claude";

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
    pub origin: Option<String>,
    pub repository: String,
    pub project: String,
    pub project_path: PathBuf,
    pub base: String,
    pub approved_operation: Option<String>,
    pub approved_request_sha256: Option<String>,
    #[serde(default)]
    pub deployment_isolation_confirmed: bool,
    #[serde(default)]
    pub checks: Vec<Check>,
}

#[derive(Clone, Debug, Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Check {
    pub program: PathBuf,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: std::collections::BTreeMap<String, String>,
    pub timeout_seconds: u64,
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
        if self.resource.path() != "/mcp"
            || self.jwks.origin() != self.issuer.origin()
            || self.port == 0
            || self.owner_subject.is_empty()
            || !repo_name(&self.repository)
            || !self.project_path.is_absolute()
            || !atom(&self.base)
            || self.base.starts_with('-')
            || self.base.contains("..")
            || self.base.ends_with(".lock")
        {
            bail!("invalid external MCP resource, issuer, owner or repository configuration");
        }
        if self.approved_operation.is_some() != self.approved_request_sha256.is_some()
            || self.approved_request_sha256.as_deref().is_some_and(|hash| {
                hash.len() != 64
                    || !hash
                        .bytes()
                        .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
            })
            || self
                .approved_operation
                .as_deref()
                .is_some_and(|key| !atom(key))
            || self.checks.iter().any(|check| {
                !check.program.is_absolute() || !(1..=2400).contains(&check.timeout_seconds)
            })
        {
            bail!("invalid operation key or local verification command");
        }
        Ok(())
    }

    pub fn metadata_url(&self) -> String {
        let mut url = self.resource.clone();
        url.set_path(DISCOVERY);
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
/// that could route this pilot to paid API inference.
pub fn require_subscription_environment() -> Result<()> {
    for name in [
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
