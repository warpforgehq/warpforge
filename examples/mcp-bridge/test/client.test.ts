// Daemon client: allowlist, reconnection and failure recovery.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ALLOWED_METHODS, DaemonClient } from '../src/daemon/client.ts';
import { operationTag, State } from '../src/state.ts';
import { listBacklogTasks } from '../src/tools/backlog.ts';
import { createExclusive, type Context } from '../src/tools/context.ts';
import { createTask } from '../src/tools/create.ts';
import { cancelTask, listTasks, pauseTask, queueDiagnostics, respondToWorkflow, resumeTask, running } from '../src/tools/tasks.ts';
import { updateBacklogTask } from '../src/tools/backlog.ts';
import { drop, fakeDaemon, tempDir, testConfig, type FakeDaemon } from './support/fixtures.ts';

describe('daemon client', () => {
  let dir: string;
  let daemon: FakeDaemon;
  let client: DaemonClient;
  let config: ReturnType<typeof testConfig>;

  beforeEach(async () => {
    dir = tempDir();
    config = testConfig(dir);
    daemon = fakeDaemon(config.daemon_file, config.project_path);
    await daemon.start();
    client = new DaemonClient({ endpointFile: config.daemon_file, clientVersion: 'test', project: config.project, projectPath: config.project_path });
  });
  afterEach(async () => {
    client.close();
    await daemon.stop();
    await State.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  it('sends nothing that could change settings, git, projects or delete data', async () => {
    const forbidden = /^(settings|accounts|project|git|app|update|history|space|automation|smiths|memory|file|dir|runtime\.(?!list$)|service|portforward|lsp|tracker|keepers|peers|channels|orchestrat)|delete|archive|remove|install|merge|updateSettings|setStorage|runner\.(stop|startNow|retry|reorder|enqueue)|agents\.(update|detect|probe|signIn)/;
    assert.deepEqual(Object.keys(ALLOWED_METHODS).filter((method) => forbidden.test(method)), []);
    for (const method of ['task.delete', 'agents.update', 'git.push', 'runner.updateSettings', 'app.quit', '__proto__']) {
      await assert.rejects(client.call(method as never), /allowlist/);
    }
    assert.deepEqual(daemon.calls, []);
  });

  it('keeps the read-only set exactly what was reviewed', () => {
    const reads = Object.entries(ALLOWED_METHODS).filter(([, kind]) => kind === 'read').map(([method]) => method).sort();
    assert.deepEqual(reads, ['backlog.list', 'listAgentLimits', 'runner.brief', 'runner.runs', 'runner.status', 'runtime.list', 'session.history',
      'sessions.list', 'state.subscribe', 'system.handshake', 'task.listWorktrees', 'workflow.list']);
  });

  it('re-reads the endpoint after restart and retains only the current daemon token', async () => {
    assert.equal((await client.state()).daemonVersion, '0.35.3');
    const oldToken = daemon.token;
    assert.equal(client.redactToken(oldToken), '[REDACTED]');
    await daemon.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await assert.rejects(client.call('runner.runs'), { kind: 'daemon_unavailable' });
    await daemon.start();
    daemon.handlers['runner.runs'] = () => ({ runs: [] });
    assert.deepEqual(await client.call('runner.runs'), { runs: [] });
    assert.notEqual(daemon.token, oldToken);
    assert.equal(client.redactToken(daemon.token), '[REDACTED]');
    assert.equal(client.redactToken(oldToken), oldToken);
  });

  it('caches tasks and project paths only for its configured project', async () => {
    daemon.tasks.push(
      { id: 't_owned', project: config.project, tags: [], status: 'waiting' },
      { id: 't_other', project: 'another-project', tags: [], status: 'running' },
    );
    const state = await client.state();
    assert.deepEqual([...state.tasks.keys()], ['t_owned']);
    assert.deepEqual(state.projects.map((project) => project.name), [config.project]);
  });

  it('revalidates project identity after reconnect and fails closed on missing paths', async () => {
    assert.equal((await client.state()).daemonVersion, '0.35.3');
    await daemon.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await daemon.start();
    daemon.handlers['state.subscribe'] = (_, socket) => {
      setImmediate(() => socket.send(JSON.stringify({ event: 'state.snapshot', data: {
        projects: [{ name: config.project, path: join(dir, 'missing-project') }], tasks: [], agents: [],
      } })));
      return null;
    };
    await assert.rejects(client.state(), { kind: 'refused' });
  });

  it('reads running child histories sequentially', async () => {
    let active = 0;
    let peak = 0;
    daemon.handlers['session.history'] = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { updates: [] };
    };
    const parent: any = { id: 'parent', status: 'running', workflowRun: { stage: 'implement' } };
    const children: any[] = Array.from({ length: 5 }, (_, i) => ({ id: `child-${i}`, parentTaskId: 'parent', status: 'running' }));
    const result = await running(await context(), parent, new Map(children.map((child) => [child.id, child])));
    assert.equal(result.length, 5);
    assert.equal(peak, 1);
  });

  it('tells an unfinished write from an unfinished read', async () => {
    daemon.handlers['task.cancel'] = () => drop;
    await assert.rejects(client.call('task.cancel', { task_id: 't' }), { kind: 'outcome_unknown' });
    daemon.handlers['runner.status'] = () => drop;
    await assert.rejects(client.call('runner.status'), { kind: 'daemon_unavailable' });
  });

  it('refuses an incompatible protocol, a wrong token and a non-loopback endpoint', async () => {
    daemon.handlers['system.handshake'] = () => ({ daemonVersion: '9', protocolCompatible: false });
    await assert.rejects(client.state(), /incompatible/);
    delete daemon.handlers['system.handshake'];
    writeFileSync(config.daemon_file, JSON.stringify({ url: 'ws://192.0.2.1:9', token: 't' }));
    await assert.rejects(client.state(), /loopback/);
    await daemon.stop();
    await daemon.start();
    const endpoint = JSON.parse((await import('node:fs')).readFileSync(config.daemon_file, 'utf8'));
    writeFileSync(config.daemon_file, JSON.stringify({ ...endpoint, token: 'wrong' }));
    await assert.rejects(client.state(), { kind: 'daemon_unavailable' });
  });

  it('does not create a task twice when the reply is lost', async () => {
    const git = (...argv: string[]) => execFileSync('git', argv, { cwd: config.project_path, stdio: 'pipe' });
    git('init', '-b', 'main');
    git('remote', 'add', 'origin', 'https://github.com/test-owner/disposable.git');
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    const agents = [{ id: 'codex', enabled: true }, { id: 'claude', enabled: true }];
    let hideCreatedTask = false;
    daemon.handlers['state.subscribe'] = (_, socket) => {
      setImmediate(() => socket.send(JSON.stringify({
        event: 'state.snapshot',
        data: { projects: [{ name: 'disposable', path: config.project_path }], tasks: hideCreatedTask ? [] : daemon.tasks, agents },
      })));
      return null;
    };
    daemon.handlers['workflow.list'] = () => ({
      workflows: [{ id: 'test-review-workflow', valid: true, stages: ['implement', 'review', 'fix'], stageAgents: ['codex', 'claude', 'codex'] }],
    });
    // Warpforge creates the task, then the connection dies before it can say so.
    daemon.handlers['task.create'] = (params) => {
      daemon.tasks.push({ id: 't_made', project: 'disposable', tags: params.tags, status: 'queued' });
      return drop;
    };
    const context: Context = { config, daemon: client, state: await State.load(config.state_file), exclusive: createExclusive(), sent: new Set() };
    const request = {
      operation_key: 'op-1', repository: 'test-owner/disposable', base: 'main', title: 'T', instructions: 'I',
      workflow: 'test-review-workflow', implementer: 'codex', reviewer: 'claude',
    };
    await assert.rejects(createTask(context, request), { kind: 'outcome_unknown' });
    assert.equal(statSync(config.state_file).mode & 0o777, 0o600);

    // A reconnect may not see the task immediately. Never submit it twice.
    hideCreatedTask = true;
    context.state = await State.load(config.state_file);
    await assert.rejects(createTask(context, request), { kind: 'outcome_unknown' });
    assert.equal(daemon.calls.filter((c) => c.method === 'task.create').length, 1);

    // Once the daemon snapshot includes the task, reconciliation returns it.
    hideCreatedTask = false;
    await daemon.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await daemon.start();
    context.state = await State.load(config.state_file);
    assert.deepEqual(await createTask(context, request), { task_id: 't_made', replayed: true });
    assert.equal(daemon.calls.filter((c) => c.method === 'task.create').length, 1);

    // A refusal creates nothing and leaves the key free.
    delete daemon.handlers['task.create'];
    await assert.rejects(createTask(context, { ...request, operation_key: 'op-2' }), { kind: 'daemon_error' });
    assert.equal(context.state.get('op-2'), undefined);
  });

  const context = async (): Promise<Context> => (
    { config, daemon: client, state: await State.load(config.state_file), exclusive: createExclusive(), sent: new Set() }
  );

  it('shows nothing once the project name points at another folder', async () => {
    mkdirSync(join(dir, 'elsewhere'));
    daemon.handlers['state.subscribe'] = (_, socket) => {
      setImmediate(() => socket.send(JSON.stringify({
        event: 'state.snapshot', data: { projects: [{ name: 'disposable', path: join(dir, 'elsewhere') }], tasks: [], agents: [] },
      })));
      return null;
    };
    for (const tool of [listTasks, listBacklogTasks, queueDiagnostics]) {
      await assert.rejects(tool(await context(), {}), /differs from the approved path/);
    }
    assert.deepEqual(daemon.calls.filter((c) => !['system.handshake', 'state.subscribe'].includes(c.method)), []);
  });

  it('does not call a task cancelled when Factory is already delivering it', async () => {
    const state = await State.load(config.state_file);
    await state.put('op', { fingerprint: 'f', task_id: 't_1', repository: config.repository, project: config.project });
    daemon.tasks.push({ id: 't_1', project: config.project, tags: [operationTag(config.project, 'op')], status: 'running' });
    const states = ['running', 'delivering'];
    daemon.handlers['runner.status'] = () => ({ entries: [{ taskId: 't_1', state: states.shift() }] });
    daemon.handlers['task.cancel'] = () => null;
    await assert.rejects(cancelTask(await context(), { task_id: 't_1' }), { kind: 'refused' });
  });

  /** A task of this project that the bridge made, as the daemon's snapshot shows it. */
  const madeTask = async (extra: Record<string, unknown> = {}) => {
    const state = await State.load(config.state_file);
    await state.put('op', { fingerprint: 'f', task_id: 't_1', repository: config.repository, project: config.project });
    daemon.tasks.push({ id: 't_1', project: config.project, tags: [operationTag(config.project, 'op')], status: 'running', ...extra });
  };

  it('will not pause, resume or answer a task that has no worktree, which would run in the checkout', async () => {
    await madeTask();
    const waiting = { workflowRun: { waiting: { kind: 'question', barrierId: 'b1' } } };
    daemon.tasks[0] = { ...daemon.tasks[0], ...waiting };
    await assert.rejects(pauseTask(await context(), { task_id: 't_1' }), { kind: 'refused' });
    await assert.rejects(resumeTask(await context(), { task_id: 't_1' }), { kind: 'refused' });
    await assert.rejects(respondToWorkflow(await context(), { task_id: 't_1', barrier_id: 'b1', action: 'reply', message: 'x' }), { kind: 'refused' });
    assert.deepEqual(daemon.calls.filter((c) => c.method.startsWith('workflow.')).map((c) => c.method), []);
  });

  it('will not change a backlog item that belongs to a task the bridge did not make', async () => {
    await madeTask();
    const item = (id: string, taskId: string | null) => ({ id, number: 1, project: config.project, title: id, body: '', status: 'todo', priority: '', taskId, createdAt: 0, updatedAt: 0 });
    daemon.handlers['backlog.list'] = () => ({ items: [item('b_foreign', 't_other'), item('b_mine', 't_1')], page: 0, pageSize: 100, total: 2, hasNextPage: false });
    daemon.handlers['backlog.update'] = (params) => item(params.item_id, 't_1');
    daemon.handlers['backlog.list'] = () => ({ items: [item('b_foreign', 't_other'), item('b_mine', 't_1'), item('b_queued', null)], page: 0, pageSize: 100, total: 3, hasNextPage: false });
    daemon.handlers['runner.status'] = () => ({ entries: [{ taskId: 't_other', itemId: 'b_queued', state: 'queued' }] });
    // Queued from the app: no taskId on the item yet, but Factory already has an entry for another task.
    await assert.rejects(updateBacklogTask(await context(), { item_id: 'b_queued', status: 'cancelled' }), { kind: 'refused' });
    await assert.rejects(updateBacklogTask(await context(), { item_id: 'b_foreign', status: 'cancelled' }), { kind: 'refused' });
    await updateBacklogTask(await context(), { item_id: 'b_mine', priority: 'high' });
    assert.deepEqual(daemon.calls.filter((c) => c.method === 'backlog.update').map((c) => c.params.item_id), ['b_mine']);
  });

  it('explicitly refuses Draft PR requests before touching the daemon', async () => {
    const request = { operation_key: 'k1', repository: config.repository, base: 'main', title: 'T', instructions: 'I', workflow: 'test-review-workflow', implementer: 'codex', reviewer: 'claude' };
    await assert.rejects(createTask(await context(), { ...request, authorize_draft: true }), { kind: 'refused', message: /not supported/ });
    assert.deepEqual(daemon.calls.map((c) => c.method).filter((m) => m !== 'state.get'), []);
    assert.equal((await context()).state.get('k1'), undefined);
  });

  it('will not start from a damaged state file', async () => {
    const path = join(dir, 'bad.json');
    writeFileSync(path, '{');
    await assert.rejects(State.load(path));
    writeFileSync(path, '{"version":2}');
    await assert.rejects(State.load(path), /invalid bridge state journal/);
  });
});
