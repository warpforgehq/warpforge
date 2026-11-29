//! Reading and writing the backlog items the runner works on, in whichever
//! backend holds them. Always the root checkout's backlog, never a worktree's
//! copy (ADR 0023 invariant 11).

use anyhow::{anyhow, Result};

use warpforge_protocol as wire;

use crate::daemon::actor::Daemon;

impl Daemon {
    /// The backlog item `item_id` of `project`, as stored now.
    pub(super) fn runner_read_item(
        &self,
        project: &str,
        item_id: &str,
    ) -> Result<Option<wire::BacklogItem>> {
        let path = self
            .project_path(project)
            .ok_or_else(|| anyhow!("unknown project '{project}'"))?;
        let store = self
            .store
            .as_ref()
            .ok_or_else(|| anyhow!("daemon has no persistent store"))?;
        let store = store.lock().unwrap_or_else(|e| e.into_inner());
        if store.backlog_storage_mode()? == wire::BacklogStorageMode::Yaml {
            return crate::daemon::backlog::read(&path, project, item_id);
        }
        Ok(store
            .get_backlog_item(item_id)?
            .filter(|item| item.project == project))
    }

    /// Set an item's user-facing status, and its task link when given.
    pub(super) fn runner_write_item(
        &self,
        project: &str,
        item_id: &str,
        status: &str,
        task_id: Option<&str>,
    ) {
        let result = self.runner_read_item(project, item_id).and_then(|item| {
            let Some(mut item) = item else {
                return Ok(());
            };
            item.status = status.to_string();
            if let Some(task_id) = task_id {
                item.task_id = Some(task_id.to_string());
            }
            item.updated_at = crate::daemon::task::now_secs();
            self.runner_store_item(project, &item)
        });
        if let Err(error) = result {
            eprintln!("[runner] could not set backlog item {item_id} to {status}: {error:#}");
        }
    }

    /// Close a local item, once, because its task's pull request merged; an
    /// item already noted for that pull request is left as the user has it, so
    /// reopening sticks. The note names the pull request once, so a re-poll or
    /// a restart changes nothing; an imported item keeps the status its tracker
    /// owns.
    pub(super) fn runner_close_item_for_merge(&self, project: &str, item_id: &str, number: u64) {
        let result = self.runner_read_item(project, item_id).and_then(|item| {
            let Some(mut item) = item else {
                return Ok(());
            };
            if item.source != "local" {
                return Ok(());
            }
            let note = format!("Closed: merged in #{number}");
            if item.body.contains(&note) {
                return Ok(());
            }
            if !item.body.is_empty() {
                item.body.push_str("\n\n");
            }
            item.body.push_str(&note);
            item.status = "done".to_string();
            item.updated_at = crate::daemon::task::now_secs();
            self.runner_store_item(project, &item)
        });
        if let Err(error) = result {
            eprintln!("[runner] could not close backlog item {item_id} on merge: {error:#}");
        }
    }

    fn runner_store_item(&self, project: &str, item: &wire::BacklogItem) -> Result<()> {
        let path = self
            .project_path(project)
            .ok_or_else(|| anyhow!("unknown project '{project}'"))?;
        let store = self
            .store
            .as_ref()
            .ok_or_else(|| anyhow!("daemon has no persistent store"))?;
        let store = store.lock().unwrap_or_else(|e| e.into_inner());
        if store.backlog_storage_mode()? == wire::BacklogStorageMode::Yaml {
            crate::daemon::backlog::write(&path, item)
        } else {
            store.upsert_backlog_item(item)
        }
    }
}
