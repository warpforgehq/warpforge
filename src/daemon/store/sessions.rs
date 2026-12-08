//! Streamed ACP session updates: the append-only transcript behind every task.

use anyhow::Result;
use std::collections::HashMap;

use warpforge_protocol as wire;

use super::snapshot::fold_for_snapshot;
use super::Store;

impl Store {
    pub fn save_session_update(&self, task_id: &str, update: &wire::SessionUpdate) -> Result<()> {
        let json = serde_json::to_string(update)?;
        let now = crate::daemon::task::now_secs() as i64;
        // created_at column may not exist on very old DBs if migration failed; fallback without it
        if self
            .conn
            .execute(
                "INSERT INTO session_updates (task_id, update_json, created_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![task_id, json, now],
            )
            .is_err()
        {
            self.conn.execute(
                "INSERT INTO session_updates (task_id, update_json) VALUES (?1, ?2)",
                rusqlite::params![task_id, json],
            )?;
        }
        Ok(())
    }

    pub fn load_session_updates(&self, task_id: &str) -> Result<Vec<wire::SessionUpdate>> {
        let mut stmt = self
            .conn
            .prepare("SELECT update_json FROM session_updates WHERE task_id = ?1 ORDER BY id")?;
        let rows = stmt.query_map(rusqlite::params![task_id], |row| row.get::<_, String>(0))?;
        let mut updates = Vec::new();
        for row in rows.filter_map(|r| r.ok()) {
            if let Ok(update) = serde_json::from_str::<wire::SessionUpdate>(&row) {
                updates.push(update);
            }
        }
        Ok(updates)
    }

    pub fn load_last_session_update(&self, task_id: &str) -> Result<Option<wire::SessionUpdate>> {
        let mut stmt = self.conn.prepare(
            "SELECT update_json FROM session_updates WHERE task_id = ?1 ORDER BY id DESC LIMIT 1",
        )?;
        let mut rows = stmt.query(rusqlite::params![task_id])?;
        if let Some(row) = rows.next()? {
            let json: String = row.get(0)?;
            Ok(serde_json::from_str::<wire::SessionUpdate>(&json).ok())
        } else {
            Ok(None)
        }
    }

    /// The newest `limit` updates of a task, oldest first, with the second
    /// each was stored. Bounded in the query, so a long history costs nothing.
    pub fn load_recent_session_updates(
        &self,
        task_id: &str,
        limit: u32,
    ) -> Result<Vec<(Option<u64>, wire::SessionUpdate)>> {
        let mut stmt = self.conn.prepare(
            "SELECT update_json, created_at FROM session_updates
             WHERE task_id = ?1 ORDER BY id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(rusqlite::params![task_id, limit], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
        })?;
        let mut updates = Vec::new();
        for row in rows {
            let (json, created_at) = row?;
            if let Ok(update) = serde_json::from_str(&json) {
                updates.push((created_at.and_then(|at| u64::try_from(at).ok()), update));
            }
        }
        updates.reverse();
        Ok(updates)
    }

    /// Latest native workflow timeline event for a task, with the timestamp
    /// persisted alongside the session update. Raw agent text and tool chatter
    /// are intentionally excluded from external status summaries.
    pub fn load_last_workflow_activity(
        &self,
        task_id: &str,
    ) -> Result<Option<(u64, wire::WorkflowEventKind, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT update_json, created_at FROM session_updates
             WHERE task_id = ?1 ORDER BY id DESC",
        )?;
        let rows = stmt.query_map(rusqlite::params![task_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
        })?;
        for row in rows {
            let (json, created_at) = row?;
            if let Ok(wire::SessionUpdate::WorkflowEvent { event, title, .. }) =
                serde_json::from_str(&json)
            {
                return Ok(created_at
                    .and_then(|at| u64::try_from(at).ok())
                    .map(|at| (at, event, title)));
            }
        }
        Ok(None)
    }

    /// First-seen timestamps of unfinished streamed tool calls, keyed by
    /// `(task_id, tool_call_id)`. Read once at daemon startup: the actor keeps
    /// only this small map rather than the full transcripts it was derived from.
    pub fn load_tool_call_starts(&self) -> Result<HashMap<(String, String), u64>> {
        let mut stmt = self
            .conn
            .prepare("SELECT task_id, update_json FROM session_updates ORDER BY id")?;
        let mut map = HashMap::new();
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows.filter_map(|r| r.ok()) {
            if let Ok(wire::SessionUpdate::ToolCall {
                tool_call_id,
                started_at,
                status,
                ..
            }) = serde_json::from_str::<wire::SessionUpdate>(&row.1)
            {
                let key = (row.0, tool_call_id);
                match status {
                    wire::ToolCallStatus::Pending | wire::ToolCallStatus::InProgress => {
                        if let Some(started_at) = started_at {
                            map.entry(key).or_insert(started_at);
                        }
                    }
                    wire::ToolCallStatus::Completed | wire::ToolCallStatus::Failed => {
                        map.remove(&key);
                    }
                }
            }
        }
        Ok(map)
    }

    /// Delete the session history of every task the user has closed — see
    /// [`super::SETTLED_TASK`] — that was left alone past `cutoff` (epoch
    /// seconds). Returns the number of rows removed. Live work is never
    /// touched.
    pub fn prune_finished_session_updates(&self, cutoff: i64) -> Result<usize> {
        let deleted = self.conn.execute(
            &format!(
                "DELETE FROM session_updates
                  WHERE task_id IN (
                    SELECT id FROM tasks
                     WHERE {settled} AND {since} < ?1
                  )",
                settled = super::SETTLED_TASK,
                since = super::SETTLED_SINCE,
            ),
            rusqlite::params![cutoff],
        )?;
        Ok(deleted)
    }

    /// Fold the write-ahead log back into the main database and truncate it.
    /// Called after a prune actually deleted rows, so the space (and a WAL
    /// that can otherwise grow to hundreds of megabytes) is returned.
    pub fn checkpoint_wal(&self) -> Result<()> {
        self.conn
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
        Ok(())
    }

    /// Load persisted histories as semantic rows. Raw ACP text chunks and
    /// repeated tool lifecycle frames remain in SQLite for replay fidelity but
    /// are folded before building the desktop snapshot.
    pub fn load_all_session_updates(&self) -> Result<HashMap<String, Vec<wire::SessionUpdate>>> {
        let mut map = self.load_all_session_updates_raw()?;
        for updates in map.values_mut() {
            *updates = fold_for_snapshot(updates);
        }
        Ok(map)
    }

    /// Every persisted update, per task, exactly as written.
    ///
    /// Unlike [`Store::load_all_session_updates`] nothing is folded or trimmed:
    /// the resume replay guard matches the agent's replay against this history
    /// chunk for chunk, so a folded `AgentText` would never compare equal and
    /// the whole turn would be emitted twice.
    pub fn load_all_session_updates_raw(
        &self,
    ) -> Result<HashMap<String, Vec<wire::SessionUpdate>>> {
        let mut stmt = self
            .conn
            .prepare("SELECT task_id, update_json FROM session_updates ORDER BY id")?;
        let mut map: HashMap<String, Vec<wire::SessionUpdate>> = HashMap::new();
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows.filter_map(|r| r.ok()) {
            if let Ok(update) = serde_json::from_str::<wire::SessionUpdate>(&row.1) {
                map.entry(row.0).or_default().push(update);
            }
        }
        Ok(map)
    }

    pub fn load_spend_rows(&self) -> Result<Vec<(String, String, Option<i64>)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT task_id, update_json, created_at FROM session_updates ORDER BY id")?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                ))
            })?
            .filter_map(|r| r.ok())
            .collect();
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wire::ToolCallStatus::*;

    #[test]
    fn load_tool_call_starts_skips_finished_calls() {
        let store = Store::open_at(std::path::Path::new(":memory:")).unwrap();
        let save = |task: &str, status, started_at| {
            store
                .save_session_update(
                    task,
                    &wire::SessionUpdate::ToolCall {
                        tool_call_id: "call".into(),
                        title: "Read".into(),
                        status,
                        started_at,
                        tool_kind: "read".into(),
                        content: None,
                    },
                )
                .unwrap();
        };

        save("finished", Pending, Some(10));
        save("finished", Completed, None);
        save("failed", InProgress, Some(20));
        save("failed", Failed, Some(20));
        save("live", Pending, Some(30));
        save("live", InProgress, Some(40));

        assert_eq!(
            store.load_tool_call_starts().unwrap(),
            HashMap::from([(("live".into(), "call".into()), 30)])
        );
    }
}
