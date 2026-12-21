//! Request dispatcher: the single exhaustive `match` over `wire::Method`.
//!
//! Every arm destructures its variant and delegates to a topic module under
//! [`dispatch`](self). Keeping the match exhaustive in one place means a new
//! method variant fails to compile here instead of becoming a silent no-op.

use warpforge_protocol as wire;

use crate::daemon::actor::DaemonHandle;
use crate::daemon::server::ServerLifecycle;

mod advisor;
mod agents;
mod automations;
mod backlog;
mod branch;
mod chats;
mod clients;
mod files;
mod folder;
mod git;
mod history;
mod html_render;
mod keep_awake;
mod keepers;
mod lsp;
mod memory;
mod orchestration;
mod peers;
mod project;
mod spaces;

use crate::daemon::actor::spaces::SpaceChange;
mod runner;
mod runtime;
mod sessions;
mod shelf;
mod sibling;
mod smiths;
mod system;
mod tasks;
mod tracker;
mod workflow;
mod workitem;
mod worktrees;

#[rustfmt::skip]
pub(super) async fn dispatch(
    handle: &DaemonHandle,
    method: wire::Method,
    lifecycle: &std::sync::Arc<ServerLifecycle>,
) -> Result<serde_json::Value, wire::RpcError> {
    use wire::Method::*;
    match method {
        SystemHandshake { client_version, protocol_version, } => system::system_handshake(handle, lifecycle, client_version, protocol_version).await,
        UpdatePrepareShutdown { expected_daemon_version, protocol_version, } => system::update_prepare_shutdown(handle, lifecycle, expected_daemon_version, protocol_version).await,
        AppQuitCheck {} => system::app_quit_check(handle, lifecycle).await,
        AppQuit {} => system::app_quit(handle, lifecycle).await,
        StateSubscribe { .. } | SettingsSubscribe {} => system::state_subscribe().await,
        SettingsGet {} => lifecycle.settings.get().await,
        SettingsPatch { desktop, migrate_local_storage } => lifecycle.settings.patch(desktop, migrate_local_storage).await,
        AutomationList { .. } | AutomationShow { .. } | AutomationCreate { .. } | AutomationUpdate { .. } | AutomationDelete { .. } | AutomationRunNow { .. } | AutomationRuns { .. } => automations::automations(handle, method).await,
        RunnerStatus { .. } | RunnerEnqueue { .. } | RunnerDequeue { .. } | RunnerReorder { .. } | RunnerStartNow { .. } | RunnerRetry { .. } | RunnerRetryCheckout { .. } | RunnerBrief { .. } | RunnerUpdateSettings { .. } | RunnerStop { .. } | RunnerRuns { .. } => runner::runner(handle, method).await,
        PeersList { .. } | PeersFeed { .. } | PeersControls {} | PeersAlerts {} | PeersSetMuted { .. } | PeersSetPaused { .. } | PeersSetStatusNote { .. } | SessionMessage { .. } | PeersUserPost { .. } | PeersUserMessage { .. } | PeersUserStarted { .. } | ChannelsList { .. } | ChannelsCreate { .. } | ChannelsRename { .. } | ChannelsDelete { .. } | ChannelsAddMember { .. } | ChannelsRemoveMember { .. } => peers::peers(handle, method).await,
        SmithsList {} | SmithsDefaults { .. } | SmithsGet { .. } | SmithsCreate(..) | SmithsUpdate { .. } | SmithsSetPaused { .. } | SmithsDelete { .. } | SmithsAcceptIdentity { .. } | SmithsRevertIdentity { .. } | SmithsStartWork { .. } | SmithsStartWorkFrom { .. } => smiths::smiths(handle, method).await,
        KeepersList { .. }
        | KeepersRead { .. }
        | KeepersSave(..)
        | KeepersState { .. }
        | KeepersDismiss { .. }
        | KeepersAcceptReply { .. }
        | KeepersDecide { .. }
        | KeepersSetSwitch { .. }
        | KeepersCheckReady { .. }
        | KeepersSendFindings { .. } => keepers::keepers(handle, method).await,
        RuntimeStopAll {} => runtime::runtime_stop_all(handle).await,
        LspStart { task_id, language, project, } => lsp::lsp_start(handle, task_id, language, project).await,
        LspSend { server_id, payload } => lsp::lsp_send(handle, server_id, payload).await,
        LspStop { server_id } => lsp::lsp_stop(handle, server_id).await,
        LanguageServersDetect {} => lsp::language_servers_detect().await,
        LanguageServersInstall { id } => lsp::language_servers_install(id).await,
        ServiceLogs { project, service, after, limit, } => runtime::service_logs(handle, project, service, after, limit).await,
        ServiceStart { project, service } => runtime::service_start(handle, project, service).await,
        ServiceStop { project, service } => runtime::service_stop(handle, project, service).await,
        ServiceRestart { project, service } => runtime::service_restart(handle, project, service).await,
        ServiceStartAll { project } => runtime::service_start_all(handle, project).await,
        ServiceStopAll { project } => runtime::service_stop_all(handle, project).await,
        PortForwardStartAll { project } => runtime::port_forward_start_all(handle, project).await,
        PortForwardStart { project, name } => runtime::port_forward_start(handle, project, name).await,
        TaskCreate { project, kind, prompt, agent, tags, include_runtime_context, worktree, worktree_base, parent_task_id, attachments, default_model, config_overrides, workflow, backlog_item_id, origin, start, advisor, factory, checkout_branch, } => tasks::task_create(handle, project, kind, prompt, agent, tags, include_runtime_context, worktree, worktree_base, parent_task_id, attachments, default_model, config_overrides, workflow, backlog_item_id, origin, start, advisor, factory, checkout_branch).await,
        OrchestratorReadInbox { parent_task_id } => orchestration::orchestrator_read_inbox(handle, parent_task_id).await,
        OrchestratorListAgents { parent_task_id, project, } => orchestration::orchestrator_list_agents(handle, parent_task_id, project).await,
        AdvisorAsk { task_id, question, context } => advisor::advisor_ask(handle, task_id, question, context).await,
        AdvisorWait { task_id } => advisor::advisor_wait(handle, task_id).await,
        DiffGet { task_id, include_ignored, repo: Some(repo) } => sibling::diff_get(handle, task_id, repo, include_ignored).await,
        DiffGet { task_id, include_ignored, repo: None } => files::diff_get(handle, task_id, include_ignored).await,
        MemoryStore { content, scope, kind, tags, project_id, created_by, } => memory::memory_store(handle, content, scope, kind, tags, project_id, created_by).await,
        MemorySearch { query, scope, limit, mode, task_id, } => memory::memory_search(handle, query, scope, limit, mode, task_id).await,
        MemoryList { scope, kind, limit, offset, task_id, } => memory::memory_list(handle, scope, kind, limit, offset, task_id).await,
        MemoryUpdate { id, content, task_id } => memory::memory_update(handle, id, content, task_id).await,
        MemoryDelete { id, task_id } => memory::memory_delete(handle, id, task_id).await,
        MemoryStats {} => memory::memory_stats(handle).await,
        MemorySetEmbedding { mode } => memory::memory_set_embedding(handle, mode).await,
        MemoryAddEdge { src_id, dst_id, relation, } => memory::memory_add_edge(handle, src_id, dst_id, relation).await,
        MemoryEdges { id } => memory::memory_edges(handle, id).await,
        DiffResolveHunk { task_id, file, hunk_index, resolution, repo: Some(repo) } => sibling::resolve_hunk(handle, task_id, repo, file, hunk_index, resolution).await,
        DiffResolveHunk { task_id, file, hunk_index, resolution, repo: None } => files::diff_resolve_hunk(handle, task_id, file, hunk_index, resolution).await,
        FileContents { task_id, path, repo: Some(repo), .. } => sibling::file_contents(handle, task_id, repo, path).await,
        FileContents { task_id, path, project, repo: None } => files::file_contents(handle, task_id, path, project).await,
        FileList { task_id, project, include_ignored, } => files::file_list(handle, task_id, project, include_ignored).await,
        DirList { task_id, project, path } => files::dir_list(handle, task_id, project, path).await,
        FileSave { task_id, path, content, project, } => files::file_save(handle, task_id, path, content, project).await,
        FileCreate { task_id, path, directory, project, } => files::file_create(handle, task_id, path, directory, project).await,
        FileRename { task_id, path, new_path, project, } => files::file_rename(handle, task_id, path, new_path, project).await,
        FileDelete { task_id, path, project } => files::file_delete(handle, task_id, path, project).await,
        FileSearch { task_id, query, limit, project, } => files::file_search(handle, task_id, query, limit, project).await,
        GitCommit { task_id, message, files, amend, repo: Some(repo), .. } => sibling::commit(handle, task_id, repo, message, files, amend).await,
        GitCommit { task_id, message, files, amend, project, repo: None } => git::git_commit(handle, task_id, message, files, amend, project).await,
        GitUpdate { task_id } => git::git_update(handle, task_id).await,
        GitBranches { task_id, project } => git::git_branches(handle, task_id, project).await,
        GitBranchPull { project, branch } => folder::branch_pull(handle, project, branch).await,
        GitRoots { task_id, project } => git::git_roots(handle, task_id, project).await,
        GitStatus { task_id, repo: Some(repo), .. } => sibling::status(handle, task_id, repo).await,
        GitStatus { task_id, project, repo: None } => git::git_status(handle, task_id, project).await,
        GitIgnored { task_id, project } => git::git_ignored(handle, task_id, project).await,
        GitAdd { task_id, paths, repo: Some(repo) } => sibling::add(handle, task_id, repo, paths).await,
        GitAdd { task_id, paths, repo: None } => git::git_add(handle, task_id, paths).await,
        GitIgnore { task_id, paths } => git::git_ignore(handle, task_id, paths).await,
        ShelfList { task_id } => shelf::shelf_list(handle, task_id).await,
        ShelfCreate { task_id, name, paths, } => shelf::shelf_create(handle, task_id, name, paths).await,
        ShelfGet { task_id, id } => shelf::shelf_get(handle, task_id, id).await,
        ShelfApply { task_id, id, drop } => shelf::shelf_apply(handle, task_id, id, drop).await,
        ShelfDrop { task_id, id } => shelf::shelf_drop(handle, task_id, id).await,
        StashList { task_id } => shelf::stash_list(handle, task_id).await,
        StashPush { task_id, message, paths, } => shelf::stash_push(handle, task_id, message, paths).await,
        StashGet { task_id, id } => shelf::stash_get(handle, task_id, id).await,
        StashApply { task_id, id, pop } => shelf::stash_apply(handle, task_id, id, pop).await,
        StashFile { task_id, id, paths } => shelf::stash_file(handle, task_id, id, paths).await,
        StashDrop { task_id, id } => shelf::stash_drop(handle, task_id, id).await,
        GitSwitchBranch { task_id, branch } => branch::git_switch_branch(handle, task_id, branch).await,
        GitBranchRename { task_id, branch, new_name, } => branch::git_branch_rename(handle, task_id, branch, new_name).await,
        GitBranchDelete { task_id, branch, force, } => branch::git_branch_delete(handle, task_id, branch, force).await,
        GitBranchCreate { task_id, name, from, checkout, overwrite, } => branch::git_branch_create(handle, task_id, name, from, checkout, overwrite).await,
        GitRebase { task_id, branch, target, } => branch::git_rebase(handle, task_id, branch, target).await,
        GitMerge { task_id, target } => branch::git_merge(handle, task_id, target).await,
        GitLastCommitMessage { task_id, repo: Some(repo) } => sibling::last_commit_message(handle, task_id, repo).await,
        GitLastCommitMessage { task_id, repo: None } => git::git_last_commit_message(handle, task_id).await,
        GitBranchCommits { task_id } => git::git_branch_commits(handle, task_id).await,
        GitCommitDiff { task_id, hash } => git::git_commit_diff(handle, task_id, hash).await,
        GitPushInfo { task_id } => git::git_push_info(handle, task_id).await,
        GitPush { task_id, force } => git::git_push(handle, task_id, force).await,
        GitCreatePr { task_id, title, body, base, } => git::git_create_pr(handle, task_id, title, body, base).await,
        TextGenerate { task_id, agent_id, kind, model, account_id, input, repo, repos } => agents::text_generate(handle, task_id, agent_id, kind, model, account_id, input, agents::repos_or(repo, repos)).await,
        TextEnhance { project, agent_id, prompt, model, } => agents::text_enhance(handle, project, agent_id, prompt, model).await,
        TaskCancel { task_id } => tasks::task_cancel(handle, task_id).await,
        TaskArchive { task_id, remove_worktree } => tasks::task_archive(handle, task_id, remove_worktree).await,
        TaskDelete { task_id, delete_folder } => chats::task_delete(handle, task_id, delete_folder).await,
        ChatFolder { task_id } => chats::chat_folder(handle, task_id).await,
        ChatCreateProject { task_id, path, init_git } => chats::chat_create_project(handle, task_id, path, init_git).await,
        TaskDeleteSettled { project, kind } => tasks::task_delete_settled(handle, project, kind).await,
        TaskSetTitle { task_id, title } => tasks::task_set_title(handle, task_id, title).await,
        TaskAdopt { task_id } => tasks::task_adopt(handle, task_id).await,
        TaskMergeWorktree { task_id, remove_worktree } => tasks::task_merge_worktree(handle, task_id, remove_worktree).await,
        TaskListWorktrees { project } => tasks::task_list_worktrees(handle, project).await,
        WorktreeList { project } => worktrees::worktree_list(handle, project).await,
        WorktreeReclaim { project, path } => worktrees::worktree_reclaim(handle, project, path).await,
        WorktreeRemoveOrphan { project, path } => worktrees::worktree_remove_orphan(handle, project, path).await,
        WorktreeSetupLog { task_id } => worktrees::worktree_setup_log(handle, task_id).await,
        TaskPullRequests { task_ids, max_age_secs } => tasks::task_pull_requests(handle, task_ids, max_age_secs).await,
        TaskSettle { task_id } => tasks::task_settle(handle, task_id).await,
        TaskUnsettle { task_id } => tasks::task_unsettle(handle, task_id).await,
        TaskSnooze { task_id, until } => tasks::task_snooze(handle, task_id, until).await,
        TaskUnsnooze { task_id } => tasks::task_unsnooze(handle, task_id).await,
        SessionsList { project } => sessions::sessions_list(handle, project).await,
        TaskResume { project, agent, session_id, title, } => tasks::task_resume(handle, project, agent, session_id, title).await,
        SessionPrompt { task_id, text, attachments, } => sessions::session_prompt(handle, task_id, text, attachments).await,
        SessionInterrupt { task_id } => sessions::session_interrupt(handle, task_id).await,
        SessionRemoveQueued { task_id, queued_id } => sessions::session_remove_queued(handle, task_id, queued_id).await,
        SessionEditQueued { task_id, queued_id, text } => sessions::session_edit_queued(handle, task_id, queued_id, text).await,
        SessionSetConfigOption { task_id, config_id, value, } => sessions::session_set_config_option(handle, task_id, config_id, value).await,
        SessionPermission { task_id, request_id, outcome, } => sessions::session_permission(handle, task_id, request_id, outcome).await,
        PortForwardStop { project, name } => runtime::port_forward_stop(handle, project, name).await,
        PortForwardStopAll { project } => runtime::port_forward_stop_all(handle, project).await,
        PortForwardLogs { project, name, after, limit, } => runtime::port_forward_logs(handle, project, name, after, limit).await,
        RuntimeList { project } => runtime::runtime_list(handle, project).await,
        ClientRegister { .. } | ClientReply { .. } | FsWatch { .. } | FsUnwatch { .. } => {
            clients::connection_scoped().await
        }
        BrowserAct { project, task_id, action } => clients::browser_act(handle, lifecycle, project, task_id, action).await,
        HtmlRender { task_id, html, title, height } => html_render::html_render(handle, task_id, html, title, height).await,
        HtmlPreview { task_id, html, width, appearance } => html_render::html_preview(lifecycle, task_id, html, width, appearance).await,
        // ── Legacy PTY terminals (the TUI's live agent panes) ──
        TerminalSpawn { project, command, cols, rows, task_id, } => runtime::terminal_spawn(handle, project, command, cols, rows, task_id).await,
        TerminalInput { terminal_id, data_b64, } => runtime::terminal_input(handle, terminal_id, data_b64).await,
        TerminalResize { terminal_id, cols, rows, } => runtime::terminal_resize(handle, terminal_id, cols, rows).await,
        TerminalKill { terminal_id } => runtime::terminal_kill(handle, terminal_id).await,
        AgentsDetect {} => agents::agents_detect(handle).await,
        AgentsUpdate { agents } => agents::agents_update(handle, agents).await,
        AgentsInstall { id, clean } => agents::agents_install(handle, id, clean).await,
        AgentsSignInStart { id } => agents::agents_sign_in_start(handle, id).await,
        AgentsSignInFinish { id, code } => agents::agents_sign_in_finish(handle, id, code).await,
        AgentsProbe { id } => agents::agents_probe(handle, id).await,
        AgentsList {} => agents::agents_list(handle).await,
        // ── Agent accounts ──
        AccountsList {} => agents::accounts_list(handle).await,
        AccountsImport { agent_id, label } => agents::accounts_import(handle, agent_id, label).await,
        AccountsRename { account_id, label } => agents::accounts_rename(handle, account_id, label).await,
        AccountsRemove { account_id } => agents::accounts_remove(handle, account_id).await,
        ListAgentLimits { refresh } => agents::list_agent_limits(handle, refresh).await,
        ListAgentSpend {} => agents::list_agent_spend(handle).await,
        AccountsSetActive { agent_id, account_id, } => agents::accounts_set_active(handle, agent_id, account_id).await,
        // ── Orchestration ──
        OrchestrateStart { project, goal } => orchestration::orchestrate_start(handle, project, goal).await,
        OrchestrateList {} => orchestration::orchestrate_list(handle).await,
        OrchestrateCancel { .. } => orchestration::orchestrate_cancel().await,
        OrchestrateGetConfig {} => orchestration::orchestrate_get_config(handle).await,
        OrchestrateSaveConfig { config } => orchestration::orchestrate_save_config(handle, config).await,
        // ── Workflows ──
        WorkflowList { project } => workflow::workflow_list(handle, project).await,
        WorkflowEject { project, id } => workflow::workflow_eject(handle, project, id).await,
        WorkflowPause { task } => workflow::workflow_pause(handle, task).await,
        WorkflowResume { task, note } => workflow::workflow_resume(handle, task, note).await,
        WorkflowReply { task, message, barrier_id } => workflow::workflow_reply(handle, task, message, barrier_id).await,
        WorkflowDecide { task, decision, rounds, note, barrier_id } => workflow::workflow_decide(handle, task, decision, rounds, note, barrier_id).await,
        WorkflowEvidence { task, name } => workflow::workflow_evidence(task, name).await,
        ProjectAdd { path, name, port_range, } => project::project_add(handle, path, name, port_range).await,
        SpaceList {} => spaces::list(handle).await,
        SpaceCreate { name } => spaces::change(handle, SpaceChange::Create(name)).await,
        SpaceRename { id, name } => spaces::change(handle, SpaceChange::Rename { id, name }).await,
        SpaceDelete { id } => spaces::change(handle, SpaceChange::Delete(id)).await,
        SpaceAddMember { id, member } => spaces::change(handle, SpaceChange::AddMember { id, member }).await,
        SpaceRemoveMember { id, member } => spaces::change(handle, SpaceChange::RemoveMember { id, member }).await,
        ProjectRemove { name, stop_resources, } => project::project_remove(handle, name, stop_resources).await,
        ProjectSetPortRange { project, range } => project::project_set_port_range(handle, project, range).await,
        BootstrapStart { project, answers } => project::bootstrap_start(handle, project, answers).await,
        BootstrapFinalize { response } => project::bootstrap_finalize(response).await,
        ProjectConfigRead { project } => handle.read_project_config(project).await,
        ProjectConfigWrite(request) => handle.write_project_config(request).await,
        // The tracker calls below run on this request task, never inside the
        // actor: the actor loop is single-threaded and awaits its handlers
        // inline, so a `gh` spawn made in there stalls every project until the
        // network answers. Only the store writes go through the actor.
        TrackerStatus {} => tracker::tracker_status().await,
        TrackerConnectLinear { api_key } => tracker::tracker_connect_linear(api_key).await,
        TrackerDisconnectLinear {} => tracker::tracker_disconnect_linear().await,
        TrackerConnectGithub { token } => tracker::tracker_connect_github(token).await,
        TrackerDisconnectGithub {} => tracker::tracker_disconnect_github().await,
        TrackerLinks {} => tracker::tracker_links(handle).await,
        WorkItemCreateExternal { item_id, provider, project, title, body, priority: _priority, status: _status, } => workitem::work_item_create_external(handle, item_id, provider, project, title, body).await,
        TrackerLinearTeams {} => tracker::tracker_linear_teams().await,
        // Network on the request task, never through the actor (ADR-0002
        // invariant 1) — an image fetch must not stall every other project.
        TrackerAttachment { url } => tracker::tracker_attachment(url).await,
        TrackerProjectSettings { project } => tracker::tracker_project_settings(handle, project).await,
        TrackerSetProjectLinearTeam { project, team_id, team_name, } => tracker::tracker_set_project_linear_team(handle, project, team_id, team_name).await,
        TrackerProjectSources { project } => tracker::tracker_project_sources(handle, project).await,
        // The PR inbox reads run on the request task like every other tracker
        // call (ADR-0002 invariant 1): the actor loop must never wait on `gh`.
        TrackerPullsList { project, state, assigned_to_me, search, limit, } => tracker::tracker_pulls_list(handle, project, state, assigned_to_me, search, limit).await,
        TrackerPullDetails { project, number } => tracker::tracker_pull_details(handle, project, number).await,
        TrackerPullDiff { project, number, from_oid, to_oid, } => tracker::tracker_pull_diff(handle, project, number, from_oid, to_oid).await,
        TrackerPullCommits { project, number } => tracker::tracker_pull_commits(handle, project, number).await,
        TrackerPullThread { project, number } => tracker::tracker_pull_thread(handle, project, number).await,
        TrackerPullChecks { project, number } => tracker::tracker_pull_checks(handle, project, number).await,
        TrackerPullComment { project, number, body, in_reply_to, } => tracker::tracker_pull_comment(handle, project, number, body, in_reply_to).await,
        TrackerPullReviewComment { project, number, path, line, side, body, start_line, start_side, } => tracker::tracker_pull_review_comment(handle, project, number, path, line, side, body, start_line, start_side).await,
        // The verdict write runs here on the request task like the other PR
        // network calls (ADR-0002 invariant 1).
        TrackerPullReview { project, number, event, body, } => tracker::tracker_pull_review(handle, project, number, event, body).await,
        WorkItemImportExternal { project, provider } => workitem::work_item_import_external(handle, project, provider).await,
        WorkItemList { project, provider, page, page_size, sort_by, sort_desc, search, status, } => workitem::work_item_list(handle, project, provider, page, page_size, sort_by, sort_desc, search, status).await,
        BacklogGetSettings {} => backlog::backlog_get_settings(handle).await,
        BacklogSetStorage { mode } => backlog::backlog_set_storage(handle, mode).await,
        SessionHistory { task_id } => sessions::session_history(handle, task_id).await,
        HistoryGetSettings {} => history::history_get_settings(handle).await,
        KeepAwakeGetSettings {} => keep_awake::keep_awake_get_settings(handle).await,
        KeepAwakeSetSettings { enabled } => keep_awake::keep_awake_set_settings(handle, enabled).await,
        HistorySetSettings { retention_days, settle_ignored_after_days, delete_closed_after_days, } => history::history_set_settings(handle, retention_days, settle_ignored_after_days, delete_closed_after_days).await,
        BacklogList { project, page, page_size, sort_by, sort_desc, search, status, source, priority, assignee, } => backlog::backlog_list(handle, project, page, page_size, sort_by, sort_desc, search, status, source, priority, assignee).await,
        BacklogCreate { project, title, body, status, priority, source, assignee, } => backlog::backlog_create(handle, project, title, body, status, priority, source, assignee).await,
        BacklogUpdate { item_id, project, title, body, status, priority, assignee, } => backlog::backlog_update(handle, item_id, project, title, body, status, priority, assignee).await,
        BacklogAttachExternal { item_id, project, provider, external_id, url, remote_status, } => backlog::backlog_attach_external(handle, item_id, project, provider, external_id, url, remote_status).await,
        BacklogDelete { item_id, project } => backlog::backlog_delete(handle, item_id, project).await,
        WorkItemLinkTask { item_id, task_id } => backlog::work_item_link_task(handle, item_id, task_id).await,
        MemoryDream { dry_run, project_id, } => memory::memory_dream(handle, dry_run, project_id).await,
        MemoryListCompaction {} => memory::memory_list_compaction(handle).await,
        MemoryResolveCompaction { id, approve, apply } => memory::memory_resolve_compaction(handle, id, approve, apply).await,
    }
}

/// One request through the dispatcher without a connection, for daemon tests
/// that run where no socket may be bound.
#[cfg(test)]
pub(crate) async fn dispatch_detached(
    handle: &DaemonHandle,
    method: wire::Method,
) -> Result<serde_json::Value, wire::RpcError> {
    let lifecycle = std::sync::Arc::new(ServerLifecycle::new(wire::DaemonOwner::External));
    dispatch(handle, method, &lifecycle).await
}
