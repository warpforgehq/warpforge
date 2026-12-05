use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::config::{self, Check, Config};

pub const TAG: &str = "external-mcp";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CreateTask {
    pub operation_key: String,
    pub repository: String,
    pub base: String,
    pub title: String,
    pub instructions: String,
    pub workflow: String,
    pub implementer: String,
    pub reviewer: String,
    pub authorize_draft: bool,
}

impl CreateTask {
    pub fn validate(&self, config: &Config) -> Result<(), String> {
        if !config::atom(&self.operation_key)
            || self.repository != config.repository
            || self.base != config.base
            || self.workflow != config::WORKFLOW
            || self.implementer != config::IMPLEMENTER
            || self.reviewer != config::REVIEWER
            || self.title.trim().is_empty()
            || self.title.len() > 140
            || self.title.contains(['\n', '\r', '\0'])
            || self.instructions.trim().is_empty()
            || self.instructions.len() > 16_000
            || self.instructions.contains('\0')
        {
            return Err(
                "invalid or unapproved repository, base, workflow, provider or task details".into(),
            );
        }
        Ok(())
    }

    pub fn fingerprint(&self) -> anyhow::Result<String> {
        Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(self)?)))
    }
}

/// Persisted with the native task and queue entry in one transaction.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Operation {
    pub key: String,
    pub fingerprint: String,
    pub task_id: String,
    pub repository: String,
    pub project: String,
    pub project_path: PathBuf,
    pub base: String,
    pub authorize_draft: bool,
    pub checks: Vec<Check>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct ReviewCheckpoint {
    pub base_sha: String,
    pub tree_sha: Option<String>,
    #[serde(default)]
    pub findings: Vec<ReviewFinding>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ReviewFinding {
    pub round: u32,
    pub severity: crate::daemon::workflow::Severity,
    pub summary: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Verification {
    pub worktree: PathBuf,
    pub candidate_sha: String,
    pub checks: Vec<CheckResult>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CheckResult {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: std::collections::BTreeMap<String, String>,
    pub started_at: i64,
    pub finished_at: i64,
    pub exit_code: Option<i32>,
    pub status: String,
    pub log: Option<PathBuf>,
    pub passed: Option<u64>,
    pub failed: Option<u64>,
    pub skipped: Option<u64>,
}
