// Acceptance against the official daemon: barriers, messages, permissions,
// pause and cancel, queueing, redaction. Each case gets its own daemon.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { ALLOWED_METHODS } from '../../src/daemon/client.ts';
import { createTask } from '../../src/tools/create.ts';
import { getTaskOutput, respondToPermission, sendSessionMessage } from '../../src/tools/sessions.ts';
import { cancelTask, getTask, listTasks, pauseTask, queueDiagnostics, respondToWorkflow, resumeTask } from '../../src/tools/tasks.ts';
import { REPOSITORY, skip, startHarness, until, type Harness, type Options } from './harness.ts';

const request = (key: string, extra: Record<string, unknown> = {}) => ({
  operation_key: key, repository: REPOSITORY, base: 'main', title: `Task ${key}`, instructions: 'Change something.',
  workflow: 'test-review-workflow', implementer: 'codex', reviewer: 'claude', ...extra,
});

describe('official daemon: controls', { skip }, () => {
  let dir: string;
  let mock: string;
  let harness: Harness | undefined;
  before(() => {
    // The sandbox denies reading parts of the real home, so run the mock from outside it.
    dir = mkdtempSync(join(tmpdir(), 'wmb-mock-'));
    mock = join(dir, 'mock-agent.mjs');
    copyFileSync(new URL('./mock-agent.mjs', import.meta.url), mock);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(async () => { await harness?.stop(); harness = undefined; });

  const start = async (options: Options) => (harness = await startHarness(options));
  const scripted = (codex: string, claude: string): Options => ({ commands: { codex: `node '${mock}' ${codex}`, claude: `node '${mock}' ${claude}` } });
  const approving = async (codex: string) => {
    const h = await start({ agents: { claude: ['approve'], codex: ['impl'] } });
    const { agents } = await h.admin('agents.list');
    await h.admin('agents.update', {
      agents: agents.map((a: any) => (a.id === 'codex' ? { ...a, acpCommand: `node '${mock}' ${codex}` } : a)),
    });
    return h;
  };
  const task = (id: string) => getTask(harness!.context, { task_id: id }) as Promise<any>;
  const waitFor = (id: string, what: string, check: (t: any) => boolean) =>
    until(what, async () => { const t = await task(id); return check(t) ? t : undefined; });

  it('replies to a workflow question only at the current barrier', async () => {
    await start({ agents: { codex: ['question', 'impl'], claude: ['approve'] } });
    const { task_id } = (await createTask(harness!.context, request('q'))) as any;
    const waiting = await waitFor(task_id, 'a question', (t) => t.pending_owner_decision === 'reply');
    assert.match(waiting.waiting_reason, /Which database/);
    assert.equal(waiting.activity, 'waiting_workflow_response');
    assert.deepEqual(waiting.sessions, []);
    await assert.rejects(respondToWorkflow(harness!.context, { task_id, barrier_id: 'stale', action: 'reply', message: 'x' }), /no longer open/);
    await assert.rejects(respondToWorkflow(harness!.context, { task_id, barrier_id: waiting.barrier_id, action: 'decide', decision: 'stop' }));
    await respondToWorkflow(harness!.context, { task_id, barrier_id: waiting.barrier_id, action: 'reply', message: 'SQLite' });
    await waitFor(task_id, 'finish', (t) => t.activity === 'finished');
  });

  it('decides at the review limit', async () => {
    await start({ agents: { codex: ['impl'], claude: ['reject'] } });
    const { task_id } = (await createTask(harness!.context, request('l', { workflow: 'one-round' }))) as any;
    const waiting = await waitFor(task_id, 'the limit', (t) => t.pending_owner_decision === 'decide');
    assert.equal(waiting.review, 'request_changes');
    await respondToWorkflow(harness!.context, { task_id, barrier_id: waiting.barrier_id, action: 'decide', decision: 'stop' });
    await waitFor(task_id, 'stop', (t) => t.activity === 'finished');
  });

  it('shows a permission request, refuses to allow it and denies it', async () => {
    await approving('permission');
    const { task_id } = (await createTask(harness!.context, request('p'))) as any;
    const waiting = await waitFor(task_id, 'a permission', (t) => t.sessions[0]?.pending_permissions.length === 1);
    assert.equal(waiting.activity, 'waiting_permission');
    const session = waiting.sessions[0];
    const permission = session.pending_permissions[0];
    assert.match(permission.details, /rm -rf build/);
    assert.deepEqual(permission.choices, ['deny']);
    const ids = { task_id, session_id: session.session_id, request_id: permission.request_id };
    await assert.rejects(respondToPermission(harness!.context, { ...ids, decision: 'allow' }), { kind: 'refused' });
    await assert.rejects(respondToPermission(harness!.context, { ...ids, request_id: 'other', decision: 'deny' }), /not pending/);
    await respondToPermission(harness!.context, { ...ids, decision: 'deny' });
    await waitFor(task_id, 'finish', (t) => t.activity === 'finished');
    const output: any = await getTaskOutput(harness!.context, { task_id });
    assert.match(output.reports.implementer_summary.text, /ANSWER:d$/);
    await assert.rejects(respondToPermission(harness!.context, { ...ids, decision: 'deny' }), { kind: 'conflict' });
  });

  it('queues a message once without exposing remote interruption', async () => {
    await approving('hang');
    const { task_id } = (await createTask(harness!.context, request('m'))) as any;
    const running = await waitFor(task_id, 'a running turn', (t) => t.sessions[0]?.last_activity !== null && t.sessions.length === 1);
    const { session_id, turn_id } = running.sessions[0];
    const base = { task_id, session_id, turn_id };
    await assert.rejects(sendSessionMessage(harness!.context, { ...base, turn_id: `${session_id}:99`, message: 'x' }), /another turn/);
    assert.equal(Object.hasOwn(ALLOWED_METHODS, 'session.interrupt'), false);
    await assert.rejects(sendSessionMessage(harness!.context, { ...base, mode: 'send_now', message: 'x' }), /unknown argument/);
    await sendSessionMessage(harness!.context, { ...base, message: 'please-stop' });
    await waitFor(task_id, 'the queue', (t) => t.sessions[0]?.queued_messages.length === 1);
    const again: any = await sendSessionMessage(harness!.context, { ...base, message: 'please-stop' });
    assert.equal(again.already_queued, true);
    assert.equal((await task(task_id)).sessions[0].queued_messages.length, 1);
    // Queueing waits behind this turn and may not be read before the workflow advances.
    assert.equal((await task(task_id)).sessions[0].queued_messages.length, 1);
    await cancelTask(harness!.context, { task_id });
  });

  it('pauses at the stage boundary, resumes and cancels', async () => {
    await start({ agents: { codex: ['slow-impl'], claude: ['approve'] } });
    const { task_id } = (await createTask(harness!.context, request('pause'))) as any;
    await waitFor(task_id, 'a running turn', (t) => t.sessions.length === 1);
    await pauseTask(harness!.context, { task_id });
    const paused = await waitFor(task_id, 'the pause', (t) => t.activity === 'paused');
    assert.equal(paused.pause_reason, 'user');
    const queue: any = await queueDiagnostics(harness!.context, {});
    assert.equal(queue.paused_workflows_occupying_slots[0].task_id, task_id);
    await resumeTask(harness!.context, { task_id, note: 'go on' });
    await waitFor(task_id, 'finish', (t) => t.activity === 'finished');
    await assert.rejects(pauseTask(harness!.context, { task_id }), { kind: 'daemon_error' });
    assert.deepEqual(await cancelTask(harness!.context, { task_id }), { task_id, active: false });
    assert.equal((await task(task_id)).review, 'approve');
  });

  it('cancels a running task and removes a queued one', async () => {
    await approving('hang');
    await harness!.admin('runner.updateSettings', { project: 'disposable', patch: { maxConcurrent: 1 } });
    const first: any = await createTask(harness!.context, request('c1'));
    await waitFor(first.task_id, 'a running turn', (t) => t.sessions.length === 1);
    const second: any = await createTask(harness!.context, request('c2'));
    const queued = await waitFor(second.task_id, 'queued', (t) => t.activity === 'queued');
    assert.equal(queued.blocked, true);

    await cancelTask(harness!.context, { task_id: second.task_id });
    await until('removal', async () => {
      const list: any = await listTasks(harness!.context, {});
      return list.tasks.find((t: any) => t.task_id === second.task_id)?.status === 'cancelled_or_removed' || undefined;
    });
    // The same key still names the removed task; it is not silently recreated.
    assert.deepEqual(await createTask(harness!.context, request('c2')), { task_id: second.task_id, replayed: true });

    await cancelTask(harness!.context, { task_id: first.task_id });
    const stopped = await waitFor(first.task_id, 'stop', (t) => t.activity === 'finished');
    assert.deepEqual(stopped.sessions, []);
  });

  it('rejects a Draft PR request before creating a native task', async () => {
    await start({});
    await assert.rejects(createTask(harness!.context, request('d', { authorize_draft: true })), /Draft PR delivery is not supported/);
    assert.deepEqual(((await listTasks(harness!.context, {})) as any).tasks, []);
  });

  it('keeps secrets, host paths and secret files out of output', async () => {
    // The project must not ignore .env here, or it would never be listed.
    await start({ agents: { claude: ['approve'], codex: ['impl'] } });
    const { agents } = await harness!.admin('agents.list');
    await harness!.admin('agents.update', { agents: agents.map((a: any) => (a.id === 'codex' ? { ...a, acpCommand: `node '${mock}' leak` } : a)) });
    const { task_id } = (await createTask(harness!.context, request('s'))) as any;
    await waitFor(task_id, 'finish', (t) => t.activity === 'finished');
    const output: any = await getTaskOutput(harness!.context, { task_id });
    assert.equal(output.changes.status, 'unavailable');
    assert.equal('diff' in output, false);

    const everything = JSON.stringify([output, await task(task_id), await listTasks(harness!.context, {})]);
    for (const secret of ['TEST_ONLY_NOT_A_CREDENTIAL', 'private-test', harness!.home, harness!.project]) {
      assert.equal(everything.includes(secret), false, `leaked ${secret}`);
    }
  });
});
