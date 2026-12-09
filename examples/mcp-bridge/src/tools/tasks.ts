// Reading Factory tasks and controlling them with the same commands the app uses.
import type { AgentAccountLimits, ItemRun, RunnerEntry, SessionUpdate, TaskInfo } from '../daemon/types.ts';
import { BridgeError, invalid, refused } from '../errors.ts';
import { clean, scrub } from '../view/redact.ts';
import { lastActivity, pendingPermissions, runningStageSessions, turnId } from '../view/session.ts';
import { taskStatus } from '../view/task.ts';
import type { Operation } from '../state.ts';
import { approved, args, owned, ownedOperations, reconcile, requireAtom, requireText, runnerStatus, type Context } from './context.ts';

const BRIDGE_VERSION = '0.1.0';

export async function health(context: Context, input: unknown) {
  args(input, {});
  const live = await context.daemon.state();
  return { status: 'ok', version: live.daemonVersion, bridge_version: BRIDGE_VERSION, repository: context.config.repository };
}

export async function getQuotas(context: Context, input: unknown) {
  args(input, {});
  const { accounts } = await context.daemon.call<{ accounts: AgentAccountLimits[] }>('listAgentLimits', { refresh: false });
  return {
    providers: ['codex', 'claude'].map((provider) => {
      const limits = accounts.filter((limit) => limit.agentId === provider).map((limit) => ({
        active: limit.active,
        plan: limit.plan ?? null,
        windows: limit.windows,
        source: limit.source,
        fetched_at: limit.fetchedAt,
        cache_status: limit.error && limit.windows.length ? 'snapshot_with_provider_error' : 'daemon_snapshot',
        exhausted: limit.windows.length ? limit.exhausted : null,
      }));
      return {
        provider,
        error: limits.length ? null : 'no quota snapshot is available; check subscription sign-in',
        accounts: limits,
      };
    }),
  };
}

async function factory(context: Context) {
  const [status, recent] = await Promise.all([
    runnerStatus(context),
    context.daemon.call<{ runs: ItemRun[] }>('runner.runs', { project: context.config.project, limit: 200 }),
  ]);
  return {
    status,
    entry: (taskId: string): RunnerEntry | undefined => status.entries.find((entry) => entry.taskId === taskId),
    // Newest first, so the first match is the latest attempt.
    run: (taskId: string): ItemRun | undefined => recent.runs.find((run) => run.taskId === taskId),
  };
}

export const history = (context: Context, taskId: string) =>
  context.daemon.call<{ updates: SessionUpdate[] }>('session.history', { task_id: taskId }).then((r) => r.updates);

/** The running stage sessions of a task with their histories. */
export async function running(context: Context, task: TaskInfo | undefined, tasks: Map<string, TaskInfo>) {
  const children = task ? runningStageSessions(task, tasks.values()) : [];
  const result = [];
  for (const child of children) {
    const updates = await history(context, child.id);
    result.push({ child, updates, permissions: pendingPermissions(updates, task!.worktree) });
  }
  return result;
}

type Running = Awaited<ReturnType<typeof running>>;

function summary(operation: Operation & { task_id: string }, tasks: Map<string, TaskInfo>, native: Awaited<ReturnType<typeof factory>>, sessions: Running) {
  const result = taskStatus({
    taskId: operation.task_id,
    task: tasks.get(operation.task_id),
    entry: native.entry(operation.task_id),
    run: native.run(operation.task_id),
    tasks: tasks.values(),
    awaiting: new Set(sessions.filter((s) => s.permissions.length).map((s) => s.child.id)),
    hold: native.status.hold ?? null,
  });
  return { ...result, status: result.status ?? 'cancelled_or_removed', wait: scrub(result.wait) };
}

export async function listTasks(context: Context, input: unknown) {
  args(input, {});
  const live = await approved(context);
  await reconcile(context, live.tasks);
  const native = await factory(context);
  const tasks = [];
  for (const operation of ownedOperations(context)) {
    tasks.push(summary(operation, live.tasks, native, await running(context, live.tasks.get(operation.task_id), live.tasks)));
  }
  return { tasks };
}

export async function getTask(context: Context, input: unknown) {
  const { task_id } = args<{ task_id: string }>(input, { task_id: 'string' }, ['task_id']);
  const { operation, task, live } = await owned(context, task_id);
  const native = await factory(context);
  const parent = task ? await history(context, task_id) : [];
  const worktree = task?.worktree;
  const current = await running(context, task, live.tasks);
  const sessions = current.map(({ child, updates, permissions }) => ({
    session_id: child.id,
    stage: task!.workflowRun!.stage,
    agent: child.agent,
    state: permissions.length ? 'waiting_permission' : 'turn_running',
    turn_id: turnId(child.id, updates),
    queued_messages: (child.queuedPrompts ?? []).slice(0, 10).map((q) => ({ from: q.initiator, preview: clean(q.text, 200, worktree) })),
    pending_permissions: permissions,
    last_activity: lastActivity(updates, worktree),
  }));
  const event = parent.findLast((update) => update.kind === 'workflow_event');
  return {
    ...summary({ ...operation, task_id }, live.tasks, native, current),
    last_meaningful_activity: event?.kind === 'workflow_event'
      ? { event: event.event, title: clean(event.title, 200, worktree) }
      : null,
    fix_rounds: parent.filter((u) => u.kind === 'workflow_event' && u.event === 'stage_started' && u.stage === 'fix').length,
    sessions,
  };
}

export async function queueDiagnostics(context: Context, input: unknown) {
  args(input, {});
  const live = await approved(context);
  await reconcile(context, live.tasks);
  const status = await runnerStatus(context);
  const ours = new Set(ownedOperations(context).map((operation) => operation.task_id));
  // Other people's titles, prompts and attachments are not this caller's.
  const entries = status.entries.map((entry) => ({
    task_id: entry.taskId, state: entry.state, wait: scrub(entry.wait ?? null), external: ours.has(entry.taskId),
  }));
  const paused = status.entries
    .filter((entry) => entry.state === 'running')
    .map((entry) => live.tasks.get(entry.taskId))
    .filter((task): task is TaskInfo => task?.workflowRun?.waiting?.kind === 'paused')
    .map((task) => ({ task_id: task.id, stage: task.workflowRun!.stage, pause_reason: task.workflowRun!.waiting!.pauseReason ?? null }));
  return {
    native_status: {
      settings: status.settings,
      entries,
      dispatched_today: status.dispatchedToday,
      hold: scrub(status.hold ?? null),
      checkout_in_use: !!status.checkout,
    },
    paused_workflows_occupying_slots: paused,
  };
}

export async function respondToWorkflow(context: Context, input: unknown) {
  const request = args<{ task_id: string; barrier_id: string; action: string; decision?: string; message?: string; rounds?: number; note?: string }>(
    input,
    { task_id: 'string', barrier_id: 'string', action: 'string', decision: 'string', message: 'string', rounds: 'integer', note: 'string' },
    ['task_id', 'barrier_id', 'action'],
  );
  if (!request.barrier_id || request.barrier_id.length > 256) throw invalid('provide the current barrier_id from get_task');
  if (request.action === 'reply') {
    requireText(request.message ?? '', 'message', 16_000);
    if (request.decision !== undefined || request.rounds !== undefined || request.note !== undefined) {
      throw invalid('reply requires message and does not accept decision, rounds or note');
    }
  } else if (request.action === 'decide') {
    if (!['extend', 'finish', 'stop'].includes(request.decision ?? '') || request.message !== undefined) {
      throw invalid('decide requires decision (extend, finish or stop) and does not accept message');
    }
    if (request.rounds !== undefined && (request.rounds < 1 || request.rounds > 5)) throw invalid('rounds must be 1 to 5');
    if (request.note !== undefined && Array.from(request.note).length > 16_000) throw invalid('note is too long');
  } else {
    throw invalid('action must be reply or decide');
  }
  const { task } = await owned(context, request.task_id);
  requireWorktree(task);
  const waiting = task?.workflowRun?.waiting;
  if (!waiting || waiting.barrierId !== request.barrier_id) {
    throw new BridgeError('conflict', 'that barrier is no longer open; read get_task again');
  }
  if (request.action === 'reply') {
    await context.daemon.call('workflow.reply', { task: request.task_id, message: request.message, barrier_id: request.barrier_id });
  } else {
    await context.daemon.call('workflow.decide', {
      task: request.task_id, decision: request.decision, rounds: request.rounds ?? null,
      note: request.note ?? null, barrier_id: request.barrier_id,
    });
  }
  return { task_id: request.task_id, applied: true };
}

/**
 * A pipeline paused before its worktree exists falls back to the project
 * checkout when it is resumed, so the owner's own files would be the agent's.
 */
function requireWorktree(task: TaskInfo | undefined): void {
  if (!task?.worktree) {
    throw refused('the task has no worktree yet, and Warpforge would run it in the project checkout; cancel it instead');
  }
}

export async function cancelTask(context: Context, input: unknown) {
  const { task_id } = args<{ task_id: string }>(input, { task_id: 'string' }, ['task_id']);
  const { task } = await owned(context, task_id);
  const find = async () => (await runnerStatus(context)).entries.find((candidate) => candidate.taskId === task_id);
  const entry = await find();
  if (entry && (entry.state === 'delivering' || entry.state === 'delivered')) throw refused('the task is already terminal');
  const cancel = () => context.daemon.call('task.cancel', { task_id });
  if (entry?.state === 'queued') {
    // It may start between the status read and the removal.
    await context.daemon.call('runner.dequeue', { project: context.config.project, task_id }).catch(async (error) => {
      if ((await find())?.state !== 'running') throw error;
      await cancel();
    });
  } else if (entry || (task && !['done', 'failed'].includes(task.workflowRun?.stage ?? ''))) {
    // A running entry is cancelled even before its pipeline exists: while the
    // worktree is prepared there is no workflow yet.
    await cancel();
  }
  const left = await find();
  if (left?.state === 'delivering' || left?.state === 'delivered') {
    throw refused('the task finished before it could be cancelled, and Factory is delivering it');
  }
  if (left?.state === 'queued' || left?.state === 'running') {
    throw new BridgeError('daemon_error', 'Warpforge still lists the task as active; read get_task and try again');
  }
  return { task_id, active: false };
}

export async function pauseTask(context: Context, input: unknown) {
  const { task_id } = args<{ task_id: string }>(input, { task_id: 'string' }, ['task_id']);
  requireWorktree((await owned(context, task_id)).task);
  await context.daemon.call('workflow.pause', { task: task_id });
  return { task_id, pause_requested: true };
}

export async function resumeTask(context: Context, input: unknown) {
  const { task_id, note } = args<{ task_id: string; note?: string }>(input, { task_id: 'string', note: 'string' }, ['task_id']);
  requireAtom(task_id, 'task_id');
  if (note !== undefined && Array.from(note).length > 16_000) throw invalid('note must be at most 16000 characters');
  requireWorktree((await owned(context, task_id)).task);
  await context.daemon.call('workflow.resume', { task: task_id, note: note ?? null });
  return { task_id, resumed: true };
}
