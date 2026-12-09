// One case per defect the independent review found. Each gets its own daemon.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { State } from '../../src/state.ts';
import { createTask } from '../../src/tools/create.ts';
import { getTaskOutput, sendSessionMessage } from '../../src/tools/sessions.ts';
import { cancelTask, getTask, listTasks, pauseTask, resumeTask } from '../../src/tools/tasks.ts';
import { REPOSITORY, skip, startHarness, until, type Harness } from './harness.ts';

const request = (key: string, extra: Record<string, unknown> = {}) => ({
  operation_key: key, repository: REPOSITORY, base: 'main', title: `Task ${key}`, instructions: 'Change something.',
  workflow: 'test-review-workflow', implementer: 'codex', reviewer: 'claude', ...extra,
});

describe('official daemon: review regressions', { skip }, () => {
  let dir: string;
  let mock: string;
  let harness: Harness | undefined;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'wmb-mock-'));
    mock = join(dir, 'mock-agent.mjs');
    copyFileSync(new URL('./mock-agent.mjs', import.meta.url), mock);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(async () => { await harness?.stop(); harness = undefined; });

  /** A daemon whose implementer runs the given behaviour; `$HOME` is the daemon's. */
  const start = async (codex: string) => {
    const h = (harness = await startHarness());
    const { agents } = await h.admin('agents.list');
    await h.admin('agents.update', {
      agents: agents.map((a: any) => (a.id === 'codex' ? { ...a, acpCommand: `node '${mock}' ${codex.replace('$HOME', h.home)}` } : a)),
    });
    return h;
  };
  const task = (id: string) => getTask(harness!.context, { task_id: id }) as Promise<any>;
  const waitFor = (id: string, what: string, check: (t: any) => boolean) =>
    until(what, async () => { const t = await task(id); return check(t) ? t : undefined; });
  const finished = (id: string) => waitFor(id, 'finish', (t) => t.activity === 'finished');

  it('uses its own worktree even when the project runs Factory in the checkout', async () => {
    const h = await start('edit');
    await h.admin('runner.updateSettings', { project: 'disposable', patch: { runLocation: 'checkout' } });
    const { task_id } = (await createTask(h.context, request('loc'))) as any;
    await finished(task_id);
    assert.ok((await h.context.daemon.state()).tasks.get(task_id)?.worktree);
    assert.equal(existsSync(join(h.project, 'change.txt')), false);
  });

  it('cancels while the worktree is still being prepared', async () => {
    const h = await start(`edit ${join(dir, 'agent-executed')}`);
    const marker = join(dir, 'agent-executed');
    writeFileSync(join(h.project, '.warpforge', 'workspace.yaml'), 'name: disposable\nworktree:\n  setup: "sleep 3"\n');
    const { task_id } = (await createTask(h.context, request('early'))) as any;
    await waitFor(task_id, 'a start', (t) => t.status === 'running');
    assert.deepEqual(await cancelTask(h.context, { task_id }), { task_id, active: false });
    // Longer than the setup, so a surviving start would have run.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    assert.equal((await task(task_id)).activity, 'finished');
    assert.equal(existsSync(marker), false, 'the agent received no prompt after early cancellation');
  });

  it('withholds all remote worktree content, including symlinks, binary and non-ASCII files', async () => {
    const h = await start('tricky $HOME/.warpforge/daemon.json');
    const { task_id } = (await createTask(h.context, request('sym'))) as any;
    await finished(task_id);
    const output: any = await getTaskOutput(h.context, { task_id });
    assert.equal(output.changes.status, 'unavailable');
    assert.equal('diff' in output, false);
    const { token } = JSON.parse(readFileSync(h.config.daemon_file, 'utf8'));
    assert.equal(JSON.stringify(output).includes(token), false);
  });

  it('reads nothing once the worktree no longer points at its own git directory', async () => {
    const h = await start('nogit');
    writeFileSync(join(h.project, 'README.md'), 'OWNER UNCOMMITTED NOTE\n');
    const { task_id } = (await createTask(h.context, request('ng'))) as any;
    await finished(task_id);
    const output: any = await getTaskOutput(h.context, { task_id });
    assert.equal(output.changes.status, 'unavailable');
    assert.equal(JSON.stringify(output).includes('OWNER UNCOMMITTED NOTE'), false);
  });

  it('does not queue a message twice when it is retried at once', async () => {
    const h = await start('hang');
    const { task_id } = (await createTask(h.context, request('retry'))) as any;
    const running = await waitFor(task_id, 'a running turn', (t) => t.sessions.length === 1 && t.sessions[0].last_activity !== null);
    const { session_id, turn_id } = running.sessions[0];
    for (let i = 0; i < 5; i += 1) {
      const message = { task_id, session_id, turn_id, message: `note ${i}` };
      const [first, second]: any[] = await Promise.all([sendSessionMessage(h.context, message), sendSessionMessage(h.context, message)]);
      assert.deepEqual([first.already_queued, second.already_queued], [false, true]);
    }
    await waitFor(task_id, 'the queue', (t) => t.sessions[0]?.queued_messages.length === 5);
  });

  it('refuses a model the workflow would silently replace', async () => {
    const h = await start('edit');
    const { agents } = await h.admin('agents.list');
    const models = [{ id: 'model', name: 'Model', category: 'model', currentValue: 'm-1', options: [{ value: 'm-1', name: 'm-1' }] }];
    await h.admin('agents.update', { agents: agents.map((a: any) => (a.id === 'codex' ? { ...a, models } : a)) });
    writeFileSync(join(h.project, '.warpforge', 'workflows', 'one-round.yaml'),
      readFileSync(join(h.project, '.warpforge', 'workflows', 'one-round.yaml'), 'utf8').replace('  agent: codex\n', '  agent: codex\n  model: m-2\n'));
    await assert.rejects(createTask(h.context, request('pin', { workflow: 'one-round', model: 'm-1' })), /pins its own model/);
    const accepted: any = await createTask(h.context, request('free', { model: 'm-1' }));
    await finished(accepted.task_id);
  });

  it('does not create a second task after losing its state file', async () => {
    const h = await start('edit');
    const { task_id } = (await createTask(h.context, request('kept'))) as any;
    await finished(task_id);
    await h.context.state.close();
    rmSync(h.config.state_file);
    h.context.state = await State.load(h.config.state_file);
    await assert.rejects(createTask(h.context, request('kept')), { kind: 'conflict' });
    assert.deepEqual(((await listTasks(h.context, {})) as any).tasks, []);
  });
  it('rejects delivery requests and creates no task', async () => {
    const h = await start('edit');
    await assert.rejects(createTask(h.context, request('no-delivery', { authorize_draft: true })), /Draft PR delivery is not supported/);
    assert.deepEqual(((await listTasks(h.context, {})) as any).tasks, []);
  });

  it('refuses to pause, or to resume after a restart, a task that has no worktree yet', async () => {
    const h = await start('edit');
    writeFileSync(join(h.project, '.warpforge', 'workspace.yaml'), 'name: disposable\nworktree:\n  setup: "sleep 4"\n');
    writeFileSync(join(h.project, 'README.md'), 'OWNER UNCOMMITTED WORK\n');
    const { task_id } = (await createTask(h.context, request('early'))) as any;
    await waitFor(task_id, 'a start', (t) => t.status === 'running');
    await assert.rejects(pauseTask(h.context, { task_id }), { kind: 'refused' });
    // The same state reached from the app, then a daemon restart.
    await h.admin('workflow.pause', { task: task_id });
    await h.restart();
    const restarted: any = (await h.context.daemon.state()).tasks.get(task_id);
    assert.ok(restarted && !restarted.worktree, 'the scenario needs a task that has no worktree after the restart');
    await assert.rejects(resumeTask(h.context, { task_id }), { kind: 'refused' });
    assert.equal(existsSync(join(h.project, 'change.txt')), false);
    assert.equal(readFileSync(join(h.project, 'README.md'), 'utf8'), 'OWNER UNCOMMITTED WORK\n');
  });
});
