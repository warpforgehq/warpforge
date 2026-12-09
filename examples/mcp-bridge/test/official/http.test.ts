// Release-backed HTTP/MCP integration: the MCP SDK talks over HTTP to a bridge
// connected to the unmodified official Warpforge daemon.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createBridgeServer } from '../../src/server.ts';
import { REPOSITORY, skip, startHarness, type Harness } from './harness.ts';

describe('official daemon: HTTP MCP', { skip }, () => {
  let harness: Harness;
  let server: ReturnType<typeof createBridgeServer>;
  let client: Client;
  let token: string;

  before(async () => {
    harness = await startHarness();
    token = 'release-backed-test-owner-token';
    server = createBridgeServer(harness.context, async (candidate) => candidate === token
      ? new Set([harness.config.read_scope, harness.config.run_scope]) : null);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    client = new Client({ name: 'warpforge-bridge-release-test', version: '0.1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  });

  after(async () => {
    await client?.close();
    server?.closeAllConnections();
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await harness?.stop();
  });

  it('lists the public tools and creates a task through HTTP against Warpforge 0.35.3', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'cancel_task', 'create_backlog_task', 'create_task', 'get_backlog_task', 'get_quotas', 'get_task', 'get_task_output',
      'health', 'list_backlog_tasks', 'list_tasks', 'pause_task', 'queue_diagnostics', 'respond_to_permission',
      'respond_to_workflow', 'resume_task', 'send_session_message', 'update_backlog_task',
    ]);
    const health: any = await client.callTool({ name: 'health', arguments: {} });
    assert.equal(health.structuredContent.version, '0.35.3');

    const created: any = await client.callTool({ name: 'create_task', arguments: {
      operation_key: 'http-release-task', repository: REPOSITORY, base: 'main',
      title: 'HTTP release test', instructions: 'Add a line to the readme.',
      workflow: 'test-review-workflow', implementer: 'codex', reviewer: 'claude',
    } });
    assert.equal(created.isError, undefined);
    assert.match(created.structuredContent.task_id, /^t_/);
    const fetched: any = await client.callTool({ name: 'get_task', arguments: { task_id: created.structuredContent.task_id } });
    assert.equal(fetched.structuredContent.task_id, created.structuredContent.task_id);
  });

  it('drains a disconnected create before releasing the state journal on shutdown', async () => {
    let entered!: () => void;
    let release!: () => void;
    const enteredCreate = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const daemon = harness.context.daemon;
    const original = daemon.call.bind(daemon);
    daemon.call = (async (method: any, params?: any) => {
      if (method === 'task.create') { entered(); await gate; }
      return original(method, params);
    }) as typeof daemon.call;

    const controller = new AbortController();
    const request = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, {
      method: 'POST', signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_task', arguments: {
        operation_key: 'http-disconnected-shutdown', repository: REPOSITORY, base: 'main',
        title: 'Disconnected shutdown', instructions: 'Complete normally.',
        workflow: 'test-review-workflow', implementer: 'codex', reviewer: 'claude',
      } } }),
    });
    await enteredCreate;
    controller.abort();
    await request.catch(() => undefined);

    const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
    let drained = false;
    const draining = server.drainTools().then(() => { drained = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(drained, false, 'shutdown waits for the disconnected mutation');
    const moduleUrl = new URL('../../src/state.ts', import.meta.url).href;
    const contender = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { State } from ${JSON.stringify(moduleUrl)}; try { await State.load(process.argv[1]); process.exitCode = 2; } catch (error) { console.log(error.message); }`,
      harness.config.state_file], { encoding: 'utf8' });
    assert.equal(contender.status, 0, contender.stderr);
    assert.match(contender.stdout, /already owned by another process/);

    release();
    await draining;
    await harness.context.state.close();
    await stopped;
    assert.equal(harness.context.state.get('http-disconnected-shutdown')?.task_id !== undefined, true);
    daemon.call = original as typeof daemon.call;
  });
});
