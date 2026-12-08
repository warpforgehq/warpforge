//! Backlog operations for the external MCP adapter. They run through the
//! daemon's own backlog commands, so storage mode, numbering and persistence
//! stay native. Nothing here queues a Factory task or starts an agent.

use serde_json::{json, Value};
use tokio::sync::oneshot;
use warpforge_protocol as wire;

use crate::daemon::actor::{Command, Daemon};
use crate::daemon::backlog::{ItemPatch, NewItem, Query};
use crate::external_mcp::{
    backlog::{item_json, same_title, BacklogRequest},
    config::Config,
};

const NOT_FOUND: &str = "backlog item not found";

impl Daemon {
    pub(super) async fn runner_external_backlog(
        &mut self,
        config: &Config,
        request: BacklogRequest,
    ) -> Result<Value, String> {
        let project = config.project.as_str();
        let path = self
            .project_path(project)
            .ok_or("register the configured project in Warpforge")?;
        if std::path::Path::new(&path) != config.project_path {
            return Err("registered project path differs from the approved canonical path".into());
        }
        match request {
            BacklogRequest::Create(request) => {
                request.validate()?;
                let title = request.title.trim().to_string();
                // The actor handles one command at a time, so this check and
                // the create below cannot interleave with a concurrent retry.
                if let Some(existing) = self.external_backlog_titled(project, &title).await? {
                    return if existing.body == request.body {
                        Ok(json!({ "item": item_json(&existing), "replayed": true }))
                    } else {
                        Err("a backlog item with this title already exists with different content; use update_backlog_task".into())
                    };
                }
                let (reply, result) = oneshot::channel();
                self.handle_backlog_command(Command::BacklogCreate {
                    item: NewItem {
                        project: project.into(),
                        title,
                        body: request.body,
                        status: request.status.unwrap_or_default(),
                        priority: request.priority.unwrap_or_default(),
                        source: "local".into(),
                        assignee: None,
                    },
                    reply,
                })
                .await;
                let item = result.await.map_err(|_| "backlog create was dropped")??;
                Ok(json!({ "item": item_json(&item), "replayed": false }))
            }
            BacklogRequest::List(request) => {
                request.validate()?;
                let page = self
                    .external_backlog_page(
                        project,
                        Query {
                            page: request.page,
                            page_size: request.page_size(),
                            sort_by: "number".into(),
                            sort_desc: false,
                            search: request.search.clone().unwrap_or_default(),
                            status: request.status.clone(),
                            source: None,
                            priority: request.priority.clone(),
                            assignee: None,
                        },
                    )
                    .await?;
                let items: Vec<_> = page
                    .items
                    .iter()
                    .filter(|item| item.project == project)
                    .map(item_json)
                    .collect();
                Ok(json!({
                    "items": items,
                    "page": page.page,
                    "page_size": page.page_size,
                    "total": page.total,
                    "has_next_page": page.has_next_page,
                }))
            }
            BacklogRequest::Get(request) => {
                request.validate()?;
                let item = self
                    .external_backlog_item(project, &path, &request.item_id)?
                    .ok_or(NOT_FOUND)?;
                Ok(json!({ "item": item_json(&item) }))
            }
            BacklogRequest::Update(request) => {
                request.validate()?;
                // The native update does not check the project in SQLite mode,
                // so ownership is established here first.
                self.external_backlog_item(project, &path, &request.item_id)?
                    .ok_or(NOT_FOUND)?;
                if let Some(title) = request.title.as_deref() {
                    if let Some(other) = self.external_backlog_titled(project, title).await? {
                        if other.id != request.item_id {
                            return Err("another backlog item already has this title".into());
                        }
                    }
                }
                let (reply, result) = oneshot::channel();
                self.handle_backlog_command(Command::BacklogUpdate {
                    patch: ItemPatch {
                        item_id: request.item_id,
                        project: project.into(),
                        title: request.title.map(|title| title.trim().to_string()),
                        body: request.body,
                        status: request.status,
                        priority: request.priority,
                        assignee: None,
                    },
                    reply,
                })
                .await;
                let item = result.await.map_err(|_| "backlog update was dropped")??;
                Ok(json!({ "item": item_json(&item) }))
            }
        }
    }

    async fn external_backlog_page(
        &mut self,
        project: &str,
        query: Query,
    ) -> Result<wire::BacklogPage, String> {
        let (reply, result) = oneshot::channel();
        self.handle_backlog_command(Command::BacklogList {
            project: project.into(),
            query,
            reply,
        })
        .await;
        result.await.map_err(|_| "backlog list was dropped")?
    }

    /// The project's item with this title, if there is one.
    async fn external_backlog_titled(
        &mut self,
        project: &str,
        title: &str,
    ) -> Result<Option<wire::BacklogItem>, String> {
        let mut page = 0;
        loop {
            let found = self
                .external_backlog_page(
                    project,
                    Query {
                        page,
                        page_size: 100,
                        sort_by: "number".into(),
                        search: title.trim().into(),
                        ..Default::default()
                    },
                )
                .await?;
            if let Some(item) = found
                .items
                .into_iter()
                .find(|item| item.project == project && same_title(&item.title, title))
            {
                return Ok(Some(item));
            }
            if !found.has_next_page {
                return Ok(None);
            }
            page += 1;
        }
    }

    /// One item of this project. An id from another project reads as absent.
    fn external_backlog_item(
        &self,
        project: &str,
        path: &str,
        item_id: &str,
    ) -> Result<Option<wire::BacklogItem>, String> {
        let store = self
            .store
            .as_ref()
            .ok_or("daemon has no persistent store")?;
        let store = store.lock().unwrap_or_else(|e| e.into_inner());
        let item = if store
            .backlog_storage_mode()
            .map_err(|_| "could not read backlog settings")?
            == wire::BacklogStorageMode::Yaml
        {
            crate::daemon::backlog::read(path, project, item_id)
        } else {
            store.get_backlog_item(item_id)
        }
        .map_err(|_| "could not read backlog item")?;
        Ok(item.filter(|item| item.project == project))
    }
}
