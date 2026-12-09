// OAuth and the HTTP/MCP surface, checked with the official MCP client.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { generateKeyPair, SignJWT } from 'jose';
import { createVerifier } from '../src/auth.ts';
import { DaemonClient } from '../src/daemon/client.ts';
import { createBridgeServer } from '../src/server.ts';
import { State } from '../src/state.ts';
import { createExclusive } from '../src/tools/context.ts';
import { fakeDaemon, issuer, tempDir, testConfig } from './support/fixtures.ts';

const WRITES = ['respond_to_permission', 'send_session_message', 'respond_to_workflow', 'cancel_task',
  'pause_task', 'resume_task', 'create_backlog_task', 'update_backlog_task', 'create_task'];
const READS = ['health', 'get_quotas', 'list_tasks', 'get_task', 'queue_diagnostics', 'get_task_output',
  'list_backlog_tasks', 'get_backlog_task'];

describe('bridge server', async () => {
  const dir = tempDir();
  const config = testConfig(dir);
  const daemon = fakeDaemon(config.daemon_file, config.project_path);
  const { keys, sign } = await issuer(config);
  const verify = createVerifier(config, keys);
  const logs: string[] = [];
  const client = new DaemonClient({ endpointFile: config.daemon_file, clientVersion: 'test', project: config.project, projectPath: config.project_path });
  let url: string;
  let server: ReturnType<typeof createBridgeServer>;

  before(async () => {
    await daemon.start();
    server = createBridgeServer({ config, daemon: client, state: await State.load(config.state_file), exclusive: createExclusive(), sent: new Set() }, verify, (l) => logs.push(l));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    client.close();
    server.closeAllConnections();
    server.close();
    await daemon.stop();
    await State.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  const rpc = (token: string | undefined, body: unknown, headers: Record<string, string> = {}, path = '/mcp') =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const call = (token: string, name: string, args: unknown = {}) =>
    rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

  it('accepts only the owner\'s unexpired RS256 token for this resource', async () => {
    assert.ok(await verify(await sign()));
    assert.ok(await verify(await sign({ aud: [config.audience, 'https://issuer.test/userinfo'] })));
    const now = Math.floor(Date.now() / 1000);
    for (const claims of [
      { iss: 'https://other.test/' }, { sub: 'other-owner' }, { azp: 'other-client' }, { azp: undefined },
      { aud: 'https://other.test/mcp' }, { exp: now - 1 }, { exp: undefined }, { nbf: now + 600 },
    ]) {
      assert.equal(await verify(await sign(claims)), null, JSON.stringify(claims));
    }
    const forged = await new SignJWT({ azp: config.oauth_client_id, scope: config.read_scope })
      .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer(config.issuer).setSubject(config.owner_subject)
      .setAudience(config.audience).setExpirationTime('5m').sign((await generateKeyPair('RS256')).privateKey);
    assert.equal(await verify(forged), null);
    const symmetric = await new SignJWT({ azp: config.oauth_client_id }).setProtectedHeader({ alg: 'HS256', kid: 'k' })
      .setIssuer(config.issuer).setSubject(config.owner_subject).setAudience(config.audience).setExpirationTime('5m')
      .sign(new TextEncoder().encode('x'.repeat(32)));
    assert.equal(await verify(symmetric), null);
    assert.equal(await verify('e30.e30.e30'), null);
    assert.equal(await verify('x'.repeat(9_000)), null);
  });

  it('publishes discovery and challenges unauthenticated callers', async () => {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const body: any = await (await fetch(`${url}${path}`)).json();
      assert.deepEqual(body.scopes_supported, [config.read_scope, config.run_scope]);
      assert.equal(body.resource, config.resource);
    }
    const anonymous = await rpc(undefined, {});
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get('www-authenticate')!, /resource_metadata="https:\/\/bridge\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
    assert.equal((await rpc('garbage', {})).status, 401);
    assert.equal((await rpc(await sign({ scope: 'other' }), {})).status, 403);
  });

  it('enforces the transport rules', async () => {
    const token = await sign();
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    assert.equal((await rpc(token, ping)).status, 200);
    assert.equal((await rpc(token, ping, { Origin: 'https://evil.test' })).status, 403);
    assert.equal((await rpc(token, ping, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await rpc(token, ping, { Accept: 'text/html' })).status, 406);
    assert.equal((await rpc(token, ping, { 'MCP-Protocol-Version': '1999-01-01' })).status, 400);
    assert.equal((await rpc(token, 'not json')).status, 400);
    assert.equal((await rpc(token, [ping])).status, 400);
    assert.equal((await rpc(token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    assert.equal((await rpc(token, ping, {}, '/other')).status, 404);
    assert.equal((await fetch(`${url}/mcp`, { headers: { Authorization: `Bearer ${token}` } })).status, 405);
    const oversized = await new Promise<number>((resolve) => {
      const req = request(`${url}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }, (res) => resolve(res.statusCode!));
      req.on('error', () => {});
      req.end('x'.repeat(300_000));
    });
    assert.equal(oversized, 413);
  });

  it('needs both scopes for every write and only read for reads', async () => {
    const reader = await sign({ scope: config.read_scope });
    const before = daemon.calls.length;
    for (const name of WRITES) {
      const response = await call(reader, name);
      assert.equal(response.status, 403, name);
      assert.match(response.headers.get('www-authenticate')!, /insufficient_scope/);
    }
    assert.equal(daemon.calls.length, before, 'a refused write reached the daemon');
    for (const name of READS) assert.equal((await call(reader, name)).status, 200, name);
    assert.equal((await call(await sign({ scope: config.run_scope }), 'health')).status, 403);
  });

  it('interoperates with the official MCP client', async () => {
    const mcp = new Client({ name: 'test', version: '1' });
    const token = await sign();
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const { tools } = await mcp.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...READS, ...WRITES].sort());
    assert.equal(tools.some((t) => t.name === 'deliver_task'), false);
    const outputTool = tools.find((t) => t.name === 'get_task_output')!;
    assert.equal('diff_path' in (outputTool.inputSchema.properties as object), false);
    for (const tool of tools) assert.equal(tool.annotations?.readOnlyHint, READS.includes(tool.name), tool.name);
    const health: any = await mcp.callTool({ name: 'health', arguments: {} });
    assert.equal(health.structuredContent.version, '0.35.3');
    const refused: any = await mcp.callTool({ name: 'get_task', arguments: { task_id: 't_unknown' } });
    assert.equal(refused.isError, true);
    assert.equal(refused.structuredContent.error.kind, 'not_found');
    const unknown: any = await mcp.callTool({ name: 'health', arguments: { extra: 1 } });
    assert.equal(unknown.structuredContent.error.kind, 'invalid_arguments');
    await assert.rejects(mcp.callTool({ name: 'delete_everything', arguments: {} }));
    await mcp.close();
  });

  it('keeps disconnected tool calls within the in-flight limit', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    daemon.handlers['listAgentLimits'] = async () => { await gate; return { accounts: [] }; };
    const token = await sign();
    const baseline = daemon.calls.filter((call) => call.method === 'listAgentLimits').length;
    const controllers = Array.from({ length: 8 }, () => new AbortController());
    const pending = controllers.map((controller) => fetch(`${url}/mcp`, {
      method: 'POST', signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_quotas', arguments: {} } }),
    }));
    const deadline = Date.now() + 3_000;
    while (daemon.calls.filter((call) => call.method === 'listAgentLimits').length < baseline + 8 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(daemon.calls.filter((call) => call.method === 'listAgentLimits').length, baseline + 8);
    controllers.forEach((controller) => controller.abort());
    await Promise.all(pending.map((promise) => promise.catch(() => undefined)));
    const overflow = await call(token, 'get_quotas');
    assert.equal(overflow.status, 503);
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal((await call(token, 'get_quotas')).status, 200);
  });

  it('never puts the daemon token or an access token in replies or logs', async () => {
    const token = await sign();
    const replies = [
      await (await call(token, 'health')).text(),
      await (await call(token, 'get_quotas')).text(),
      await (await call(token, 'queue_diagnostics')).text(),
    ];
    for (const text of [...replies, ...logs]) {
      assert.equal(text.includes(daemon.token), false);
      assert.equal(text.includes(token), false);
    }
    assert.ok(logs.some((line) => line.startsWith('tool=health result=ok')));
  });
});
