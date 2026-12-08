use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use warpforge_protocol::RunnerEntry;

use super::Store;
use crate::daemon::task::Task;
use crate::external_mcp::tasks::Operation;

pub(super) fn init(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS external_mcp_operations (
            operation_key TEXT PRIMARY KEY,
            task_id TEXT NOT NULL UNIQUE,
            project TEXT NOT NULL,
            operation_json TEXT NOT NULL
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

    pub fn authorize_external_delivery(&self, operation: &Operation) -> Result<()> {
        let changed = self.conn.execute(
            "UPDATE external_mcp_operations SET operation_json=?1 WHERE task_id=?2 AND operation_key=?3",
            params![serde_json::to_string(operation)?, operation.task_id, operation.key],
        )?;
        anyhow::ensure!(changed == 1, "external task operation disappeared");
        Ok(())
    }
}
