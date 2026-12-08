//! Lifecycle controls for existing external workflows, delegated to the
//! native workflow controller after the usual external-task authorization.

use serde_json::{json, Value};

use crate::daemon::actor::Daemon;
use crate::external_mcp::{control::ResumeTask, Config};

impl Daemon {
    pub(super) async fn runner_external_pause(
        &mut self,
        config: &Config,
        task_id: &str,
    ) -> Result<Value, String> {
        if !crate::external_mcp::config::atom(task_id) {
            return Err("provide a valid task_id".into());
        }
        self.external_authorized(config, task_id).await?;
        self.workflow_pause(task_id)?;
        Ok(json!({"task_id": task_id, "pause_requested": true}))
    }

    pub(super) async fn runner_external_resume(
        &mut self,
        config: &Config,
        request: ResumeTask,
    ) -> Result<Value, String> {
        request.validate()?;
        self.external_authorized(config, &request.task_id).await?;
        self.workflow_resume(&request.task_id, request.note).await?;
        Ok(json!({"task_id": request.task_id, "resumed": true}))
    }
}
