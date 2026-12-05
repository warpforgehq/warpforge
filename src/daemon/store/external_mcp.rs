use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use warpforge_protocol::RunnerEntry;

use super::Store;
use crate::daemon::task::Task;
use crate::external_mcp::tasks::{Operation, Verification};

pub(super) fn init(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS external_mcp_operations (
            operation_key TEXT PRIMARY KEY,
            task_id TEXT NOT NULL UNIQUE,
            project TEXT NOT NULL,
            operation_json TEXT NOT NULL,
            verification_json TEXT
        );",
    )?;
    Ok(())
}

impl Store {
    /// Called within the persistence worker's transaction. No task or queue
    /// entry becomes visible before its durable operation identity exists.
    pub fn insert_external_task(
        &self,
        operation: &Operation,
        task: &Task,
        entry: &RunnerEntry,
    ) -> Result<()> {
        // The worker has a transaction already. The named savepoint keeps this
        // ask atomic if one of its writes fails inside that batch.
        self.conn.execute_batch("SAVEPOINT external_mcp_task")?;
        let result = (|| {
            self.conn.execute(
                "INSERT INTO external_mcp_operations
                    (operation_key, task_id, project, operation_json) VALUES (?1, ?2, ?3, ?4)",
                params![
                    operation.key,
                    operation.task_id,
                    operation.project,
                    serde_json::to_string(operation)?
                ],
            )?;
            self.upsert_task(task)?;
            self.upsert_runner_entry(entry)
        })();
        if result.is_err() {
            self.conn.execute_batch("ROLLBACK TO external_mcp_task")?;
        }
        self.conn.execute_batch("RELEASE external_mcp_task")?;
        result
    }

    pub fn external_operation(&self, key: &str) -> Result<Option<Operation>> {
        self.read_external(
            "SELECT operation_json FROM external_mcp_operations WHERE operation_key=?1",
            key,
        )
    }

    pub fn external_task(&self, id: &str) -> Result<Option<Operation>> {
        self.read_external(
            "SELECT operation_json FROM external_mcp_operations WHERE task_id=?1",
            id,
        )
    }

    fn read_external(&self, sql: &str, value: &str) -> Result<Option<Operation>> {
        let json = self
            .conn
            .query_row(sql, [value], |row| row.get::<_, String>(0))
            .optional()?;
        json.map(|json| serde_json::from_str(&json).map_err(Into::into))
            .transpose()
    }

    pub fn external_tasks(&self, project: &str) -> Result<Vec<Operation>> {
        let mut stmt = self.conn.prepare(
            "SELECT operation_json FROM external_mcp_operations WHERE project=?1 ORDER BY rowid DESC LIMIT 50",
        )?;
        let rows = stmt.query_map([project], |row| row.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    pub fn external_workflow_tail(
        &self,
        id: &str,
    ) -> Result<Vec<warpforge_protocol::SessionUpdate>> {
        let mut stmt = self.conn.prepare(
            "SELECT update_json FROM session_updates WHERE task_id=?1 ORDER BY id DESC LIMIT 20",
        )?;
        let rows = stmt.query_map([id], |row| row.get::<_, String>(0))?;
        let mut updates = Vec::new();
        for row in rows {
            let update = serde_json::from_str(&row?)?;
            if matches!(
                update,
                warpforge_protocol::SessionUpdate::WorkflowEvent { .. }
            ) {
                updates.push(update);
            }
        }
        updates.reverse();
        Ok(updates)
    }

    pub fn external_verification(&self, id: &str) -> Result<Option<Verification>> {
        let json = self
            .conn
            .query_row(
                "SELECT verification_json FROM external_mcp_operations WHERE task_id=?1",
                [id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        json.map(|json| serde_json::from_str(&json).map_err(Into::into))
            .transpose()
    }

    pub fn save_external_verification(&self, id: &str, report: &Verification) -> Result<()> {
        let updated = self.conn.execute(
            "UPDATE external_mcp_operations SET verification_json=?1 WHERE task_id=?2",
            params![serde_json::to_string(report)?, id],
        )?;
        anyhow::ensure!(updated == 1, "external task record is missing");
        Ok(())
    }
}
