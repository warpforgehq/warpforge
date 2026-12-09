// One task's status, projected from native records. Independent of MCP.
import type { ItemRun, RunnerEntry, TaskInfo } from '../daemon/types.ts';
import { clean, show } from './redact.ts';
import { runningStageSessions } from './session.ts';

/**
 * One word for what the task is actually doing; `running` alone does not say.
 * @param awaiting ids of sessions with an unanswered permission, read from
 * their history: the daemon sets `pendingPermission` only in full snapshots.
 */
export function activity(task: TaskInfo | undefined, entry: RunnerEntry | undefined, tasks: Iterable<TaskInfo>, awaiting: ReadonlySet<string>): string {
  if (entry?.state === 'queued') return 'queued';
  if (entry?.state === 'delivering') return 'delivering';
  const run = task?.workflowRun;
  if (!task || !run) return 'unknown';
  if (run.stage === 'done' || run.stage === 'failed') return 'finished';
  if (run.waiting) return run.waiting.kind === 'paused' ? 'paused' : 'waiting_workflow_response';
  const all = [...tasks];
  const running = runningStageSessions(task, all);
  if (running.some((child) => awaiting.has(child.id))) return 'waiting_permission';
  if (running.length) return 'turn_running';
  return all.some((child) => child.parentTaskId === task.id && child.status === 'waiting') ? 'turn_idle' : 'no_live_session';
}

export interface StatusInput {
  taskId: string;
  task: TaskInfo | undefined;
  entry: RunnerEntry | undefined;
  run: ItemRun | undefined;
  tasks: Iterable<TaskInfo>;
  awaiting: ReadonlySet<string>;
  /** Why nothing queued in the project may start. */
  hold: unknown;
}

export function taskStatus({ taskId, task, entry, run, tasks, awaiting, hold }: StatusInput) {
  const wait = entry?.wait ?? (entry?.state === 'queued' ? hold : null) ?? null;
  const workflow = task?.workflowRun;
  const waiting = workflow?.waiting;
  const decide = waiting?.kind === 'limit';
  const reply = waiting?.kind === 'question';
  const stage = entry?.state === 'queued' ? 'queued' : workflow?.stage ?? null;
  return {
    task_id: taskId,
    title: task?.title ? clean(task.title, 200) : null,
    backlog_item_id: task?.backlogItemId ?? null,
    workflow: task?.tags.find((tag) => tag.startsWith('workflow:'))?.slice('workflow:'.length) ?? null,
    agent: task?.agent ?? null,
    model: task?.model ?? null,
    status: task?.status ?? null,
    activity: activity(task, entry, tasks, awaiting),
    stage,
    waiting_reason: waiting?.question ? show(waiting.question, { worktree: task?.worktree, limit: 4_000, keywords: false }).text : null,
    pause_reason: waiting?.pauseReason ?? null,
    blocked_reason: task?.blockedReason ? clean(task.blockedReason, 1_000, task.worktree) : null,
    pending_owner_decision: reply ? 'reply' : decide ? 'decide' : null,
    available_native_decision_options: decide ? ['extend', 'finish', 'stop'] : reply ? ['reply'] : [],
    native_response_action: reply ? 'workflow.reply' : decide ? 'workflow.decide' : null,
    barrier_id: waiting?.barrierId ?? null,
    review: workflow?.verdict ?? null,
    rounds: workflow?.round ?? run?.rounds ?? null,
    // Warpforge writes the count only when the run ends.
    fix_rounds: run && run.outcome !== 'running' ? run.fixRounds : null,
    blocked: !!wait || task?.status === 'blocked',
    wait,
    outcome: run?.outcome ?? null,
  };
}
