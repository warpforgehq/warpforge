// The bridge's MCP tools and their read/write scope requirements.
import type { Config } from '../config.ts';
import { createBacklogTask, getBacklogTask, listBacklogTasks, PRIORITIES, STATUSES, updateBacklogTask } from './backlog.ts';
import type { Context } from './context.ts';
import { AGENTS, createTask, REVIEWERS } from './create.ts';
import { getTaskOutput, respondToPermission, sendSessionMessage } from './sessions.ts';
import {
  cancelTask, getQuotas, getTask, health, listTasks, pauseTask, queueDiagnostics, respondToWorkflow, resumeTask,
} from './tasks.ts';

type Schema = Record<string, unknown>;

export interface Tool {
  name: string;
  description: string;
  readOnly: boolean;
  inputSchema: (config: Config) => Schema;
  run: (context: Context, input: unknown) => Promise<unknown>;
}

const object = (properties: Schema = {}, required: string[] = []) => () => ({
  type: 'object', properties, additionalProperties: false, ...(required.length ? { required } : {}),
});
const string = (maxLength?: number) => ({ type: 'string', ...(maxLength ? { maxLength } : {}) });
const taskId = object({ task_id: string() }, ['task_id']);

const read = (name: string, description: string, inputSchema: Tool['inputSchema'], run: Tool['run']): Tool =>
  ({ name, description, inputSchema, run, readOnly: true });
const write = (name: string, description: string, inputSchema: Tool['inputSchema'], run: Tool['run']): Tool =>
  ({ name, description, inputSchema, run, readOnly: false });

export const TOOLS: Tool[] = [
  read('health', 'Read the Warpforge version and approved repository.', object(), health),
  read('get_quotas', 'Read the native Codex and Claude account limit snapshots.', object(), getQuotas),
  read('list_tasks', 'List this repository\'s external Factory tasks.', object(), listTasks),
  read('get_task', 'Read a redacted status snapshot for an external Factory task. `activity` says what it is actually doing; status=running alone does not mean work is progressing. `sessions` lists the running stage\'s agent sessions with turn_id, queued messages, last activity and pending permission requests.', taskId, getTask),
  read('queue_diagnostics', 'Read the native Factory scheduler status for this approved project: hold, per-task wait reasons, settings, daily starts, and paused workflows that still occupy concurrency slots.', object(), queueDiagnostics),
  read('get_task_output', 'Read bounded, redacted results of an external task: latest agent output, plan, implementer summary, final report and review verdict with reviewer output. Remote worktree file names, metadata and contents are withheld because Warpforge does not attest worktree path containment.',
    taskId, getTaskOutput),
  write('respond_to_permission', 'Deny one pending permission request of a running stage session. Allowing is not available from here, because Warpforge does not say whether a request leaves the agent sandbox; the owner allows it in the Warpforge app.',
    object({ task_id: string(), session_id: string(), request_id: string(), decision: { enum: ['deny'] } }, ['task_id', 'session_id', 'request_id', 'decision']), respondToPermission),
  write('send_session_message', 'Queue the owner\'s message for a running stage session, naming the session_id and turn_id get_task reports. It waits behind the running turn and does not interrupt it or answer a permission request. Warpforge may advance the workflow before the queued message is read; re-read state before messaging a session near completion.',
    object({ task_id: string(), session_id: string(), turn_id: string(), message: string(16_000) }, ['task_id', 'session_id', 'turn_id', 'message']), sendSessionMessage),
  write('respond_to_workflow', 'Reply to the current native workflow question or decide at its current limit barrier. Requires the barrier_id returned by get_task; decisions are extend, finish or stop.',
    object({
      task_id: string(), barrier_id: string(), action: { enum: ['reply', 'decide'] }, decision: { enum: ['extend', 'finish', 'stop'] },
      message: string(16_000), rounds: { type: 'integer', minimum: 1, maximum: 5 }, note: string(16_000),
    }, ['task_id', 'barrier_id', 'action']), respondToWorkflow),
  write('cancel_task', 'Stop a queued or active external Factory task. A queued task that never started is removed by Warpforge.', taskId, cancelTask),
  write('pause_task', 'Request a native soft pause: the current stage finishes its turn and the next does not start.', taskId, pauseTask),
  write('resume_task', 'Resume a paused workflow; an optional note is passed to the next stage as guidance.',
    object({ task_id: string(), note: string(16_000) }, ['task_id']), resumeTask),
  read('list_backlog_tasks', 'List this project\'s native Backlog items in number order. Optional filters: status, priority, search, page, page_size.',
    object({
      status: { enum: STATUSES }, priority: { enum: PRIORITIES }, search: string(200),
      page: { type: 'integer', minimum: 0 }, page_size: { type: 'integer', minimum: 1, maximum: 100 },
    }), listBacklogTasks),
  read('get_backlog_task', 'Read one native Backlog item of this project.', object({ item_id: string() }, ['item_id']), getBacklogTask),
  write('create_backlog_task', 'Add an item to this project\'s native Backlog without starting anything. Repeating a create with the same title and body returns the existing item (replayed=true); the same title with a different body is rejected.',
    object({ title: string(140), body: string(16_000), status: { enum: STATUSES }, priority: { enum: PRIORITIES } }, ['title']), createBacklogTask),
  write('update_backlog_task', 'Change the title, body, status or priority of one native Backlog item of this project. Absent fields are left alone.',
    object({ item_id: string(), title: string(140), body: string(16_000), status: { enum: STATUSES }, priority: { enum: PRIORITIES } }, ['item_id']), updateBacklogTask),
  write('create_task', 'Queue a task in native Factory with a workflow, in its own worktree forked from the repository\'s default branch. This bridge does not deliver Draft PRs. Keep the same operation_key on retry. Set backlog_item_id to run an existing Backlog item (omit title and instructions). implementer implements and repairs, reviewer reviews; the call is refused when the workflow does not run exactly that pair. model is the implementer\'s model and is refused when that agent does not list it.',
    (config) => object({
      operation_key: string(128), repository: string(), base: string(),
      title: string(140), instructions: string(16_000),
      workflow: { enum: config.workflows }, implementer: { enum: AGENTS }, reviewer: { enum: REVIEWERS },
      model: string(128), backlog_item_id: string(128),
    }, ['operation_key', 'repository', 'base', 'workflow', 'implementer', 'reviewer'])(), createTask),
];

/** A write needs both scopes. */
export const requiredScopes = (config: Config, tool: Tool) =>
  tool.readOnly ? [config.read_scope] : [config.read_scope, config.run_scope];

export function listing(config: Config) {
  return TOOLS.map((tool) => {
    const securitySchemes = [{ type: 'oauth2', scopes: requiredScopes(config, tool) }];
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema(config),
      annotations: { readOnlyHint: tool.readOnly, destructiveHint: !tool.readOnly },
      securitySchemes,
      _meta: { securitySchemes },
    };
  });
}
