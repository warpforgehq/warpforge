// What a session's history says it is doing. Pure functions over native
// updates, independent of the MCP transport.
import type { SessionUpdate, TaskInfo } from '../daemon/types.ts';
import { clean, show } from './redact.ts';

const SUMMARY = 200;

export function latestText(updates: SessionUpdate[]): string {
  const chunks: string[] = [];
  for (let i = updates.length - 1; i >= 0; i -= 1) {
    const update = updates[i]!;
    if (update.kind === 'agent_text') chunks.push(update.text);
    else if ((update.kind === 'turn_ended' || update.kind === 'user_message') && chunks.length) break;
  }
  return chunks.reverse().join('');
}

export function recentTools(updates: SessionUpdate[], worktree?: string, limit = 10) {
  const seen = new Set<string>();
  const tools: { title: string; status: string }[] = [];
  for (let i = updates.length - 1; i >= 0 && tools.length < limit; i -= 1) {
    const update = updates[i]!;
    if (update.kind !== 'tool_call' || seen.has(update.tool_call_id)) continue;
    seen.add(update.tool_call_id);
    tools.push({ title: clean(update.title, SUMMARY, worktree), status: update.status });
  }
  return tools.reverse();
}

export function lastActivity(updates: SessionUpdate[], worktree?: string) {
  for (let i = updates.length - 1; i >= 0; i -= 1) {
    const update = updates[i]!;
    const summary =
      update.kind === 'agent_text' ? ['agent_text', update.text]
      : update.kind === 'tool_call' ? ['tool_call', update.title]
      : update.kind === 'file_edit' ? ['file_edit', update.path]
      : update.kind === 'permission_request' ? ['permission_request', update.title]
      : update.kind === 'permission_resolved' ? ['permission_resolved', update.outcome]
      : update.kind === 'user_message' ? ['owner_message', update.text]
      : update.kind === 'turn_ended' ? ['turn_ended', update.stop_reason]
      : undefined;
    if (summary) {
      return { kind: summary[0]!, summary: show(summary[1]!, { worktree, limit: SUMMARY, keep: 'end' }).text };
    }
  }
  return null;
}

/**
 * Identity of the turn a session is on. The daemon does not expose one, so it
 * is the number of turns that have ended: it changes whenever a turn does.
 */
export const turnId = (sessionId: string, updates: SessionUpdate[]) =>
  `${sessionId}:${updates.filter((u) => u.kind === 'turn_ended').length}`;

export interface PendingPermission {
  request_id: string;
  tool: string;
  kind: string;
  details: string;
  details_complete: boolean;
  choices: 'deny'[];
  limitation: string;
}

const NO_REMOTE_ALLOW =
  'Warpforge does not say whether this request leaves the agent sandbox, so it can only be denied here; allow it in the Warpforge app';

const APP_ONLY = 'answer this prompt in the Warpforge app';

/**
 * Requests with no resolution yet. A request raised before the last finished
 * turn is gone: nothing would receive its answer. Allowing is never offered.
 */
export function pendingPermissions(updates: SessionUpdate[], worktree?: string): PendingPermission[] {
  const open = new Map<string, Extract<SessionUpdate, { kind: 'permission_request' }>>();
  for (const update of updates) {
    if (update.kind === 'permission_request') open.set(update.request_id, update);
    else if (update.kind === 'permission_resolved') open.delete(update.request_id);
    else if (update.kind === 'turn_ended') open.clear();
  }
  return [...open.values()].map((request) => {
    let title = request.title;
    let content: string | undefined;
    let kind = '';
    for (const update of updates) {
      if (update.kind === 'tool_call' && update.tool_call_id === request.tool_call_id) {
        title = update.title;
        content = update.content ?? content;
        kind = update.tool_kind ?? kind;
      }
    }
    const parts = [title, request.title !== title ? request.title : '', content ?? '', request.browser_origin ?? ''];
    const details = show(parts.filter(Boolean).join('\n'), { worktree, limit: 4_000 });
    // Warpforge's own prompt (a browser site grant) is not an agent's request.
    const own = request.browser_origin !== undefined;
    return {
      request_id: request.request_id,
      tool: clean(title, SUMMARY, worktree),
      kind,
      details: details.text,
      // The API does not say the shown content is the whole request.
      details_complete: false,
      choices: !own && request.options.includes('deny') ? ['deny' as const] : [],
      limitation: own ? APP_ONLY : NO_REMOTE_ALLOW,
    };
  });
}

/** Stage sessions that are running a turn now. A finished one is never listed: prompting it would restart an agent. */
export function runningStageSessions(parent: TaskInfo, tasks: Iterable<TaskInfo>): TaskInfo[] {
  if (!parent.workflowRun || parent.workflowRun.waiting || parent.status !== 'running') return [];
  return [...tasks]
    .filter((task) => task.parentTaskId === parent.id && task.status === 'running')
    .sort((a, b) => a.id.localeCompare(b.id));
}

export const allStageSessions = (parentId: string, tasks: Iterable<TaskInfo>) =>
  [...tasks].filter((task) => task.parentTaskId === parentId)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
