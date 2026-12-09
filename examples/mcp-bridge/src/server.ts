// Stateless MCP over HTTP on loopback, for one OAuth owner.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Verifier } from './auth.ts';
import { BridgeError } from './errors.ts';
import { listing, requiredScopes, TOOLS } from './tools/catalog.ts';
import type { Context } from './tools/context.ts';
import { clean } from './view/redact.ts';

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
// 16,000 characters escaped as \uXXXX pairs come to about 190 KiB.
const MAX_BODY = 256 * 1024;
const MAX_ACTIVE = 32;
const MAX_TOOL_IN_FLIGHT = 8;

export type BridgeServer = Server & { drainTools: () => Promise<void> };

export type Log = (line: string) => void;

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...headers,
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createBridgeServer(context: Context, verify: Verifier, log: Log = () => {}): BridgeServer {
  const { config } = context;
  const resource = new URL(config.resource);
  const metadataPath = `/.well-known/oauth-protected-resource${resource.pathname}`;
  const metadataUrl = new URL(metadataPath, resource).href;
  const discovery = new Set(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', metadataPath]);
  let active = 0;
  let toolsInFlight = 0;
  const drainWaiters = new Set<() => void>();

  const challenge = (res: ServerResponse, status: number, scopes: string[], error?: string) =>
    send(res, status, undefined, {
      'WWW-Authenticate': `Bearer resource_metadata="${metadataUrl}", scope="${scopes.join(' ')}"${error ? `, error="${error}"` : ''}`,
    });

  async function callTool(name: string, input: unknown) {
    const tool = TOOLS.find((candidate) => candidate.name === name)!;
    try {
      const text = context.daemon.redactToken(JSON.stringify(await tool.run(context, input)));
      log(`tool=${name} result=ok`);
      return { content: [{ type: 'text', text }], structuredContent: JSON.parse(text) };
    } catch (error) {
      const kind = error instanceof BridgeError ? error.kind : 'internal';
      // Unexpected errors may quote anything, so only their class is reported.
      const message = error instanceof BridgeError ? context.daemon.redactToken(clean(error.message, 1_000)) : 'internal error';
      log(`tool=${name} result=${kind}${error instanceof BridgeError ? '' : ` class=${(error as Error)?.constructor?.name}`}`);
      return { isError: true, content: [{ type: 'text', text: message }], structuredContent: { error: { kind, message } } };
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const origin = req.headers.origin;
    if (origin !== undefined && (!config.origin || origin !== config.origin)) return send(res, 403);
    const path = (req.url ?? '').split('?')[0]!;
    if (req.method === 'GET' && discovery.has(path)) {
      return send(res, 200, {
        resource: config.resource,
        authorization_servers: [config.issuer],
        scopes_supported: [config.read_scope, config.run_scope],
        bearer_methods_supported: ['header'],
      });
    }
    if (path !== '/mcp') return send(res, 404);

    const token = /^bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return challenge(res, 401, [config.read_scope]);
    const scopes = await verify(token);
    if (!scopes) return challenge(res, 401, [config.read_scope], 'invalid_token');
    if (!scopes.has(config.read_scope)) return challenge(res, 403, [config.read_scope], 'insufficient_scope');
    if (req.method !== 'POST') return send(res, 405, undefined, { Allow: 'POST' });

    const version = req.headers['mcp-protocol-version'];
    if (version !== undefined && !PROTOCOLS.includes(String(version))) return send(res, 400);
    if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') return send(res, 415);
    const accept = req.headers.accept;
    if (accept !== undefined && !accept.split(',').some((item) => ['application/json', '*/*'].includes(item.split(';')[0]!.trim()))) {
      return send(res, 406);
    }
    const body = await readBody(req);
    if (body === null) return send(res, 413, undefined, { Connection: 'close' });

    let message: { jsonrpc?: string; id?: unknown; method?: unknown; params?: any };
    try { message = JSON.parse(body); } catch { return send(res, 400, rpcError(null, -32600, 'Invalid request')); }
    if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return send(res, 400, rpcError(null, -32600, 'Invalid request'));
    }
    const id = message.id;
    if (id === undefined || id === null) return send(res, 202);
    if (typeof id !== 'string' && typeof id !== 'number') return send(res, 400, rpcError(null, -32600, 'Invalid request id'));

    let result: unknown;
    switch (message.method) {
      case 'initialize': {
        const wanted = message.params?.protocolVersion;
        result = {
          protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'warpforge', version: '0.1.0' },
        };
        break;
      }
      case 'ping':
        result = {};
        break;
      case 'tools/list':
        result = { tools: listing(config) };
        break;
      case 'tools/call': {
        const name = message.params?.name;
        if (typeof name !== 'string') return send(res, 200, rpcError(id, -32602, 'Missing tool name'));
        const tool = TOOLS.find((candidate) => candidate.name === name);
        if (!tool) return send(res, 200, rpcError(id, -32602, 'Unknown tool'));
        const required = requiredScopes(config, tool);
        if (!required.every((scope) => scopes.has(scope))) return challenge(res, 403, required, 'insufficient_scope');
        if (toolsInFlight >= MAX_TOOL_IN_FLIGHT) return send(res, 503);
        toolsInFlight += 1;
        try {
          result = await callTool(name, message.params?.arguments);
        } finally {
          toolsInFlight -= 1;
          if (toolsInFlight === 0) {
            for (const resolve of drainWaiters) resolve();
            drainWaiters.clear();
          }
        }
        break;
      }
      default:
        return send(res, 200, rpcError(id, -32601, 'Method not found'));
    }
    return send(res, 200, { jsonrpc: '2.0', id, result });
  }

  const server = createServer((req, res) => {
    if (active >= MAX_ACTIVE) return send(res, 503);
    active += 1;
    res.on('close', () => { active -= 1; });
    handle(req, res).catch(() => {
      log('http result=internal');
      if (!res.headersSent) send(res, 500);
      else res.end();
    });
  });
  server.headersTimeout = 8_000;
  server.requestTimeout = 15_000;
  return Object.assign(server, {
    drainTools: async () => {
      if (toolsInFlight === 0) return;
      await new Promise<void>((resolve) => drainWaiters.add(resolve));
    },
  });
}
