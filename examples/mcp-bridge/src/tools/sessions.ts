// Agent output, messages and permission denial for the bridge's own tasks.
import { createHash } from 'node:crypto';
import type { SessionUpdate } from '../daemon/types.ts';
import { BridgeError, invalid, notFound, refused } from '../errors.ts';
import { clean, show } from '../view/redact.ts';
import { allStageSessions, latestText, pendingPermissions, recentTools, runningStageSessions, turnId } from '../view/session.ts';
import { args, owned, requireAtom, requireText, type Context } from './context.ts';
import { history } from './tasks.ts';

const PROGRESS = 6_000;
const REPORT = 8_000;

const unavailable = (reason: string) => ({ status: 'unavailable', reason });

export function section(text: string | undefined, worktree: string | undefined, limit: number, keep: 'start' | 'end' = 'start') {
  if (!text?.trim()) return { status: 'empty' };
  const shown = show(text, { worktree, limit, keep });
  return { status: 'available', text: shown.text, truncated: shown.truncated, redacted: shown.redacted };
}

/** Which stage each child ran, and who reviewed last, from the pipeline's own events. */
export function pipeline(parent: SessionUpdate[]) {
  const stages = new Map<string, string>();
  let reviewers: string[] = [];
  for (const update of parent) {
    if (update.kind !== 'workflow_event' || !update.stage) continue;
    const agents = (update as { agents?: { taskId: string }[] }).agents ?? [];
    for (const agent of agents) stages.set(agent.taskId, update.stage);
    if (update.stage === 'review' && update.event === 'stage_started' && agents.length) reviewers = agents.map((a) => a.taskId);
  }
  return { stages, reviewers };
}

export async function getTaskOutput(context: Context, input: unknown) {
  const { task_id } = args<{ task_id: string }>(input, { task_id: 'string' }, ['task_id']);
  const { task, live } = await owned(context, task_id);
  if (!task) throw notFound('the task no longer exists in Warpforge');
  const worktree = task.worktree;
  const parent = await history(context, task_id);
  const { stages, reviewers: lastReviewers } = pipeline(parent);
  const children = allStageSessions(task_id, live.tasks.values());
  const running = new Set(runningStageSessions(task, live.tasks.values()).map((child) => child.id));
  const shown = running.size ? children.filter((child) => running.has(child.id)) : children.slice(-1);

  const transcripts = new Map<string, SessionUpdate[]>();
  const read = async (id: string) => {
    if (!transcripts.has(id)) transcripts.set(id, await history(context, id));
    return transcripts.get(id)!;
  };
  const lastOf = async (...wanted: string[]) => {
    const child = children.findLast((candidate) => wanted.includes(stages.get(candidate.id) ?? ''));
    return child ? latestText(await read(child.id)) : undefined;
  };

  const sessions = [];
  for (const child of shown) {
    const updates = await read(child.id);
    sessions.push({
      session_id: child.id,
      stage: stages.get(child.id) ?? null,
      agent: child.agent,
      current: running.has(child.id),
      output: updates.length ? section(latestText(updates), worktree, PROGRESS, 'end') : unavailable('no history is stored for this session'),
      recent_tools: recentTools(updates, worktree),
    });
  }
  const run = task.workflowRun;
  // The latest review round only; earlier verdicts would read as current.
  const reviewers = children.filter((child) => lastReviewers.includes(child.id));
  let review: Record<string, unknown>;
  if (!run) review = unavailable('the task has no workflow run yet');
  else if (!run.verdict) review = { status: 'empty', reason: 'no review round has finished' };
  else {
    const reviewerOutputs = [];
    for (const child of reviewers) reviewerOutputs.push({
      session_id: child.id,
      agent: child.agent,
      ...section(latestText(await read(child.id)), worktree, REPORT, 'end'),
    });
    review = {
        status: 'available',
        verdict: run.verdict,
        round: run.round,
        reviewer_outputs: reviewerOutputs,
        open_findings: unavailable('Warpforge does not expose structured findings; read reviewer_outputs'),
      };
  }
  return {
    task_id,
    progress: sessions.length ? { status: 'available', sessions } : unavailable('no stage session has started'),
    reports: {
      plan: section(await lastOf('plan'), worktree, REPORT),
      implementer_summary: section(await lastOf('implement', 'fix'), worktree, REPORT, 'end'),
      final: section(run?.report, worktree, REPORT),
    },
    review,
    preview: unavailable('Warpforge keeps no preview or evidence registry for a task; produced files are listed under changes'),
    // Warpforge supplies a worktree path but does not attest that it remains
    // under the approved project filesystem boundary. Do not read its files.
    changes: unavailable('changed file metadata is withheld because Warpforge does not attest worktree path containment'),
  };
}

/** A session the task is running right now, with its stored history. */
async function currentSession(context: Context, taskId: string, sessionId: string) {
  requireAtom(sessionId, 'session_id');
  const { task, live } = await owned(context, taskId);
  const child = task && runningStageSessions(task, live.tasks.values()).find((candidate) => candidate.id === sessionId);
  if (!child) throw new BridgeError('conflict', 'that session is not running a stage of this task; read get_task again');
  return { child, updates: await history(context, sessionId) };
}

export async function respondToPermission(context: Context, input: unknown) {
  const { task_id, session_id, request_id, decision } = args<{ task_id: string; session_id: string; request_id: string; decision: string }>(
    input, { task_id: 'string', session_id: 'string', request_id: 'string', decision: 'string' },
    ['task_id', 'session_id', 'request_id', 'decision'],
  );
  if (decision === 'allow') {
    throw refused('allowing is not available from here: Warpforge does not say whether a request leaves the agent sandbox; allow it in the Warpforge app');
  }
  if (decision !== 'deny') throw invalid('decision must be deny');
  if (!request_id || request_id.length > 256) throw invalid('invalid request_id');
  const { updates } = await currentSession(context, task_id, session_id);
  const request = pendingPermissions(updates).find((candidate) => candidate.request_id === request_id);
  if (!request) throw new BridgeError('conflict', 'that permission request is not pending on this session; read get_task again');
  if (!request.choices.includes('deny')) throw refused('the agent did not offer a deny choice for this request');
  await context.daemon.call('session.permission', { task_id: session_id, request_id, outcome: 'deny' });
  return { task_id, session_id, request_id, decision: 'deny', applied: true };
}

export async function sendSessionMessage(context: Context, input: unknown) {
  const request = args<{ task_id: string; session_id: string; turn_id: string; message: string }>(
    input,
    { task_id: 'string', session_id: 'string', turn_id: 'string', message: 'string' },
    ['task_id', 'session_id', 'turn_id', 'message'],
  );
  const { message } = request;
  requireText(message, 'message', 16_000);
  return context.exclusive(async () => {
    const { child, updates } = await currentSession(context, request.task_id, request.session_id);
    if (turnId(child.id, updates) !== request.turn_id) {
      throw new BridgeError('conflict', 'the session has moved to another turn; read get_task again');
    }
    const queued = child.queuedPrompts ?? [];
    // A retried queue call must not say the same thing twice. The queue event
    // can arrive after the reply, so what was just sent is remembered too.
    const sentKey = `${request.turn_id}\n${createHash('sha256').update(message).digest('hex')}`;
    const alreadyQueued = context.sent.has(sentKey) || queued.some((q) => q.initiator === 'user' && q.text === message);
    if (!alreadyQueued) {
      // Remembered before the call: a lost reply must not make a retry send it twice.
      context.sent.add(sentKey);
      try {
        await context.daemon.call('session.prompt', { task_id: child.id, text: message });
      } catch (error) {
        if (!(error instanceof BridgeError && error.kind === 'outcome_unknown')) context.sent.delete(sentKey);
        throw error;
      }
    }
    return {
      task_id: request.task_id,
      session_id: child.id,
      mode: 'queue',
      already_queued: alreadyQueued,
      unanswered_permissions: pendingPermissions(updates).map((p) => p.request_id),
      note: 'Queued behind the running turn. The pipeline may move on before this message is read. Pending permissions were not answered; re-read state before messaging a session near completion.',
    };
  });
}
