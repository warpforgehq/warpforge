//! Backlog arguments for the external MCP adapter. Items live in the native
//! backlog (SQLite or YAML, whichever the daemon is configured for); this file
//! only validates what an external caller may send and shapes what it sees.
//! The project is never an argument: it is always the approved one.

use serde::Deserialize;
use serde_json::{json, Value};
use warpforge_protocol as wire;

use super::config;

pub const STATUSES: [&str; 5] = ["todo", "in_progress", "waiting", "done", "cancelled"];
pub const PRIORITIES: [&str; 5] = ["none", "low", "medium", "high", "urgent"];

const MAX_TITLE: usize = 140;
const MAX_BODY: usize = 16_000;
const MAX_SEARCH: usize = 200;
const DEFAULT_PAGE_SIZE: u32 = 50;

pub enum BacklogRequest {
    Create(CreateBacklogTask),
    List(ListBacklogTasks),
    Get(BacklogItemId),
    Update(UpdateBacklogTask),
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateBacklogTask {
    pub title: String,
    #[serde(default)]
    pub body: String,
    pub priority: Option<String>,
    pub status: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListBacklogTasks {
    pub status: Option<String>,
    pub priority: Option<String>,
    pub search: Option<String>,
    #[serde(default)]
    pub page: u32,
    pub page_size: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BacklogItemId {
    pub item_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateBacklogTask {
    pub item_id: String,
    pub title: Option<String>,
    pub body: Option<String>,
    pub priority: Option<String>,
    pub status: Option<String>,
}

const INVALID: &str = "invalid backlog task details";

fn title_ok(title: &str) -> bool {
    let title = title.trim();
    !title.is_empty() && title.chars().count() <= MAX_TITLE && !title.contains(['\n', '\r', '\0'])
}

fn body_ok(body: &str) -> bool {
    body.chars().count() <= MAX_BODY && !body.contains('\0')
}

fn word_ok(value: &Option<String>, allowed: &[&str]) -> bool {
    value
        .as_deref()
        .is_none_or(|value| allowed.contains(&value))
}

fn item_id_ok(id: &str) -> bool {
    config::atom(id)
}

impl CreateBacklogTask {
    pub fn validate(&self) -> Result<(), String> {
        if !title_ok(&self.title)
            || !body_ok(&self.body)
            || !word_ok(&self.priority, &PRIORITIES)
            || !word_ok(&self.status, &STATUSES)
        {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

impl ListBacklogTasks {
    pub fn validate(&self) -> Result<(), String> {
        if !word_ok(&self.status, &STATUSES)
            || !word_ok(&self.priority, &PRIORITIES)
            || self
                .search
                .as_deref()
                .is_some_and(|search| search.chars().count() > MAX_SEARCH || search.contains('\0'))
            || self
                .page_size
                .is_some_and(|size| !(1..=100).contains(&size))
        {
            return Err(INVALID.into());
        }
        Ok(())
    }

    pub fn page_size(&self) -> u32 {
        self.page_size.unwrap_or(DEFAULT_PAGE_SIZE)
    }
}

impl BacklogItemId {
    pub fn validate(&self) -> Result<(), String> {
        item_id_ok(&self.item_id)
            .then_some(())
            .ok_or_else(|| "invalid item_id".into())
    }
}

impl UpdateBacklogTask {
    pub fn validate(&self) -> Result<(), String> {
        if !item_id_ok(&self.item_id) {
            return Err("invalid item_id".into());
        }
        if self.title.is_none()
            && self.body.is_none()
            && self.priority.is_none()
            && self.status.is_none()
        {
            return Err("nothing to update: give title, body, status or priority".into());
        }
        if self.title.as_deref().is_some_and(|title| !title_ok(title))
            || self.body.as_deref().is_some_and(|body| !body_ok(body))
            || !word_ok(&self.priority, &PRIORITIES)
            || !word_ok(&self.status, &STATUSES)
        {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

/// What an external caller sees of an item. Tracker links and assignees are
/// not part of this surface.
pub fn item_json(item: &wire::BacklogItem) -> Value {
    json!({
        "item_id": item.id,
        "number": item.number,
        "title": item.title,
        "body": item.body,
        "status": item.status,
        "priority": item.priority,
        "task_id": item.task_id,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
    })
}

/// A title identifies an item for retry protection, ignoring case and
/// surrounding space.
pub fn same_title(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}
