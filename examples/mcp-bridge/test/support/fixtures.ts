// Shared test fixtures: a config, an OAuth key pair and a fake daemon.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseConfig, type Config } from '../../src/config.ts';

export const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), 'wmb-unit-')));

export const rawConfig = (dir: string, extra: Record<string, unknown> = {}) => ({
  port: 0,
  resource: 'https://bridge.test/mcp',
  issuer: 'https://issuer.test/',
  jwks: 'https://issuer.test/.well-known/jwks.json',
  owner_subject: 'test-owner-subject',
  oauth_client_id: 'test-client',
  repository: 'test-owner/disposable',
  project: 'disposable',
  project_path: join(dir, 'disposable'),
  base: 'main',
  workflows: ['test-review-workflow', 'review-loop'],
  state_file: join(dir, 'state', 'state.json'),
  daemon_file: join(dir, 'daemon.json'),
  ...extra,
});

export const testConfig = (dir: string, extra: Record<string, unknown> = {}): Config => {
  const config = parseConfig(rawConfig(dir, extra));
  mkdirSync(config.project_path, { recursive: true });
  return config;
};

export async function issuer(config: Config) {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256', use: 'sig' }] });
  const sign = (claims: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: config.issuer, sub: config.owner_subject, aud: config.audience, azp: config.oauth_client_id,
      exp: now + 600, scope: `${config.read_scope} ${config.run_scope}`, ...claims,
    };
    return new SignJWT(JSON.parse(JSON.stringify(payload))).setProtectedHeader({ alg: 'RS256', kid: 'k' }).sign(privateKey);
  };
  return { keys, sign };
}

export interface FakeDaemon {
  /** Methods received, in order. */
  calls: { method: string; params: any }[];
  tasks: any[];
  /** Return a result, or `drop` to close the socket without answering. */
  handlers: Record<string, (params: any, socket: WebSocket) => unknown>;
  token: string;
  /** Push an unsolicited event frame to every connected client. */
  push: (frame: unknown) => void;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

export const drop = Symbol('drop');

export function fakeDaemon(endpointFile: string, projectPath: string): FakeDaemon {
  let server: WebSocketServer | undefined;
  let starts = 0;
  const daemon: FakeDaemon = {
    calls: [],
    tasks: [],
    handlers: {},
    token: '',
    push: (frame) => { for (const c of server?.clients ?? []) c.send(JSON.stringify(frame)); },
    start: async () => {
      starts += 1;
      daemon.token = `fake-daemon-token-${starts}`;
      server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      await new Promise((resolve) => server!.once('listening', resolve));
      server.on('connection', (socket) => {
        let authed = false;
        socket.on('message', (data) => {
          const frame = JSON.parse(String(data));
          if (!authed) {
            if (frame.auth === daemon.token) authed = true;
            else socket.close();
            return;
          }
          const { id, method, params } = frame;
          daemon.calls.push({ method, params });
          const reply = (result: unknown) => socket.send(JSON.stringify({ id, result }));
          if (daemon.handlers[method]) {
            const result = daemon.handlers[method]!(params, socket);
            if (result === drop) socket.terminate();
            else if (result instanceof Promise) result.then(reply, (error) => socket.send(JSON.stringify({ id, error: { code: 'daemon_error', message: String(error) } })));
            else if (result instanceof Error) socket.send(JSON.stringify({ id, error: { code: 'daemon_error', message: result.message } }));
            else reply(result);
          } else if (method === 'system.handshake') {
            reply({ daemonVersion: '0.35.3', protocolCompatible: true });
          } else if (method === 'state.subscribe') {
            reply(null);
            socket.send(JSON.stringify({
              event: 'state.snapshot',
              data: { projects: [{ name: 'disposable', path: projectPath }], tasks: daemon.tasks, agents: [] },
            }));
          } else {
            socket.send(JSON.stringify({ id, error: { code: 'invalid_request', message: `unexpected ${method}` } }));
          }
        });
      });
      const { port } = server.address() as { port: number };
      writeFileSync(endpointFile, JSON.stringify({ url: `ws://127.0.0.1:${port}`, token: daemon.token }), { mode: 0o600 });
    },
    stop: async () => {
      for (const client of server?.clients ?? []) client.terminate();
      await new Promise((resolve) => server?.close(resolve));
    },
  };
  return daemon;
}
