// Acceptance against the official daemon: create, monitor, read, idempotency,
// Backlog and reconnection.
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { describe, it, before, after } from 'node:test';
import { State } from '../../src/state.ts';
import { createBacklogTask, getBacklogTask, listBacklogTasks, updateBacklogTask } from '../../src/tools/backlog.ts';
import { createTask } from '../../src/tools/create.ts';
import { getTaskOutput } from '../../src/tools/sessions.ts';
import { cancelTask, getQuotas, getTask, health, listTasks, queueDiagnostics } from '../../src/tools/tasks.ts';
import { REPOSITORY, skip, startHarness, until, type Harness } from './harness.ts';

const request = (key: string, extra: Record<string, unknown> = {}) => ({
  operation_key: key,
  repository: REPOSITORY,
  base: 'main',
  title: `Task ${key}`,
  instructions: 'Add a line to the readme.',
  workflow: 'test-review-workflow',
  implementer: 'codex',
  reviewer: 'claude',
  ...extra,
});

describe('official daemon: lifecycle', { skip }, () => {
  let harness: Harness;
  before(async () => { harness = await startHarness(); });
  after(async () => { await harness?.stop(); });

  const finished = (taskId: string) => until(`task ${taskId} to finish`, async () => {
    const task: any = await getTask(harness.context, { task_id: taskId });
    return task.activity === 'finished' ? task : undefined;
  });

  it('connects and reads without creating anything', async () => {
    const result: any = await health(harness.context, {});
    assert.equal(result.status, 'ok');
    assert.match(result.version, /^\d+\.\d+\.\d+/);
    assert.deepEqual(((await listTasks(harness.context, {})) as any).tasks, []);
    const quotas: any = await getQuotas(harness.context, {});
    assert.deepEqual(quotas.providers.map((p: any) => p.provider), ['codex', 'claude']);
    const queue: any = await queueDiagnostics(harness.context, {});
    assert.deepEqual(queue.native_status.entries, []);
  });

  it('refuses selections Factory would silently change', async () => {
    await assert.rejects(createTask(harness.context, request('r1', { implementer: 'claude' })), /not claude/);
    await assert.rejects(createTask(harness.context, request('r2', { model: 'nonexistent' })), /model/);
    await assert.rejects(createTask(harness.context, request('r3', { base: 'other' })), /unapproved/);
    await assert.rejects(createTask(harness.context, request('r4', { workflow: 'other' })), /not enabled/);
    assert.deepEqual(((await listTasks(harness.context, {})) as any).tasks, []);
  });

  it('runs a task end to end once per operation key', async () => {
    const [first, second]: any[] = await Promise.all([
      createTask(harness.context, request('k1')),
      createTask(harness.context, request('k1')),
    ]);
    assert.equal(first.task_id, second.task_id);
    assert.deepEqual([first.replayed, second.replayed].sort(), [false, true]);
    await assert.rejects(createTask(harness.context, request('k1', { instructions: 'Something else' })), /already bound/);

    const task = await finished(first.task_id);
    assert.equal(task.review, 'approve');
    assert.equal(task.title, 'Task k1');
    assert.equal(task.workflow, 'test-review-workflow');

    const output: any = await getTaskOutput(harness.context, { task_id: first.task_id });
    assert.match(output.reports.implementer_summary.text, /IMPL-DONE/);
    assert.equal(output.review.verdict, 'approve');
    assert.match(output.review.reviewer_outputs[0].text, /Looks good/);
    assert.equal(output.reports.final.status, 'available');
    assert.doesNotMatch(JSON.stringify(output), new RegExp(harness.project));

    assert.equal(output.changes.status, 'unavailable');
    assert.equal('diff' in output, false);
  });

  it('keeps tasks it did not create invisible', async () => {
    const foreign = await harness.admin('task.create', {
      project: 'disposable', prompt: 'owner task', agent: 'codex', workflow: 'test-review-workflow',
      tags: [], factory: { deliver: false, runLocation: 'worktree' },
    });
    const list: any = await listTasks(harness.context, {});
    assert.equal(list.tasks.some((t: any) => t.task_id === foreign.taskId), false);
    for (const tool of [getTask, getTaskOutput, cancelTask]) {
      await assert.rejects(tool(harness.context, { task_id: foreign.taskId }), /external task not found/);
    }
  });

  it('finds a task again when its create reply was lost', async () => {
    const created: any = await createTask(harness.context, request('lost'));
    const operation = harness.context.state.get('lost')!;
    const { task_id: _, ...pending } = operation;
    await harness.context.state.put('lost', pending);
    const replay: any = await createTask(harness.context, request('lost'));
    assert.deepEqual(replay, { task_id: created.task_id, replayed: true });
    await finished(created.task_id);
  });

  it('manages the native Backlog and runs an item', async () => {
    const first: any = await createBacklogTask(harness.context, { title: 'Item one', body: 'Do it', priority: 'high' });
    assert.equal(first.replayed, false);
    assert.equal(((await createBacklogTask(harness.context, { title: 'item ONE', body: 'Do it' })) as any).replayed, true);
    await assert.rejects(createBacklogTask(harness.context, { title: 'Item one', body: 'Different' }), /already exists/);
    const id = first.item.item_id;
    const updated: any = await updateBacklogTask(harness.context, { item_id: id, body: 'Do it well' });
    assert.equal(updated.item.body, 'Do it well');
    assert.equal(updated.item.priority, 'high');
    assert.equal(((await getBacklogTask(harness.context, { item_id: id })) as any).item.title, 'Item one');
    assert.equal(((await listBacklogTasks(harness.context, { search: 'Item' })) as any).total, 1);

    const { title: _t, instructions: _i, ...linked } = request('item', { backlog_item_id: id });
    const created: any = await createTask(harness.context, linked);
    const task = await finished(created.task_id);
    assert.equal(task.backlog_item_id, id);
    assert.equal(task.title, 'Item one');
    // The native lifecycle moved the item, so it cannot be run again by accident.
    await assert.rejects(createTask(harness.context, { ...linked, operation_key: 'item-again' }), /set it to todo|already has/);
  });

  it('explicitly refuses Draft PR delivery requests and creates no task', async () => {
    const before: any = await listTasks(harness.context, {});
    await assert.rejects(createTask(harness.context, request('no-delivery', { authorize_draft: true })), /Draft PR delivery is not supported/);
    const after: any = await listTasks(harness.context, {});
    assert.deepEqual(after.tasks.map((t: any) => t.task_id), before.tasks.map((t: any) => t.task_id));
  });

  it('survives a daemon restart and a bridge restart', async () => {
    const before: any = await listTasks(harness.context, {});
    await harness.restart();
    const after: any = await listTasks(harness.context, {});
    assert.deepEqual(after.tasks.map((t: any) => t.task_id), before.tasks.map((t: any) => t.task_id));

    await harness.context.state.close();
    harness.context.state = await State.load(harness.config.state_file);
    const replay: any = await createTask(harness.context, request('k1'));
    assert.equal(replay.replayed, true);
  });

  it('reports an absent daemon without leaking anything', async () => {
    const endpoint = harness.config.daemon_file;
    harness.context.daemon.close();
    const { DaemonClient } = await import('../../src/daemon/client.ts');
    harness.context.daemon = new DaemonClient({ endpointFile: `${endpoint}.missing`, clientVersion: 'test', project: harness.config.project, projectPath: harness.config.project_path });
    await assert.rejects(health(harness.context, {}), { kind: 'daemon_unavailable' });
    await writeFile(`${endpoint}.missing`, JSON.stringify({ url: 'ws://127.0.0.1:1', token: 'x' }), { mode: 0o600 });
    await assert.rejects(health(harness.context, {}), { kind: 'daemon_unavailable' });
    await rm(`${endpoint}.missing`);
    harness.context.daemon = new DaemonClient({ endpointFile: endpoint, clientVersion: 'test', project: harness.config.project, projectPath: harness.config.project_path });
    assert.equal(((await health(harness.context, {})) as any).status, 'ok');
  });

});
