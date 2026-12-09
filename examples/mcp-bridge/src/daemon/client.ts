// Client for Warpforge's local WebSocket API.
import { readFile, realpath } from 'node:fs/promises';
import { BridgeError } from '../errors.ts';
import type { Snapshot, TaskInfo } from './types.ts';

/**
 * The only daemon methods this process can send. The daemon token grants full
 * control of Warpforge, so this list is the boundary: settings, accounts,
 * project config, git, deletion and shutdown are deliberately absent.
 */
export const ALLOWED_METHODS = {
  'system.handshake': 'read',
  'state.subscribe': 'read',
  listAgentLimits: 'read',
  'workflow.list': 'read',
  'runner.status': 'read',
  'runner.runs': 'read',
  'runner.brief': 'read',
  'session.history': 'read',
  'sessions.list': 'read',
  'runtime.list': 'read',
  'task.listWorktrees': 'read',
  'backlog.list': 'read',
  'backlog.create': 'write',
  'backlog.update': 'write',
  'task.create': 'write',
  'task.cancel': 'write',
  'runner.dequeue': 'write',
  'workflow.pause': 'write',
  'workflow.resume': 'write',
  'workflow.reply': 'write',
  'workflow.decide': 'write',
  'session.prompt': 'write',
  'session.permission': 'write',
} as const;

export type Method = keyof typeof ALLOWED_METHODS;

export const PROTOCOL_VERSION = 1;
const CALL_TIMEOUT_MS = 20_000;
const CONNECT_TIMEOUT_MS = 8_000;

interface Endpoint { url: string; token: string }

interface Pending {
  method: Method;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface Connection {
  socket: WebSocket;
  pending: Map<number, Pending>;
  tasks: Map<string, TaskInfo>;
  snapshot: Omit<Snapshot, 'tasks'>;
  daemonVersion: string;
  /** When the daemon last sent anything, as a freshness signal for readers of the cached state. */
  lastFrameAt: number;
}

async function readEndpoint(path: string): Promise<Endpoint> {
  let value: { url?: unknown; token?: unknown };
  try {
    value = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new BridgeError('daemon_unavailable', 'Warpforge is not running: its endpoint file cannot be read');
  }
  const { url, token } = value;
  if (typeof url !== 'string' || typeof token !== 'string' || !token) {
    throw new BridgeError('daemon_unavailable', 'the Warpforge endpoint file has no address and token');
  }
  const parsed = new URL(url);
  if (parsed.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
    throw new BridgeError('daemon_unavailable', 'the Warpforge endpoint is not a loopback address');
  }
  return { url, token };
}

export class DaemonClient {
  #endpointFile: string;
  #clientVersion: string;
  #connection: Connection | undefined;
  #connecting: Promise<Connection> | undefined;
  #nextId = 0;
  #token: string | undefined;
  #project: string;
  #projectPath: string;
  #closed = false;

  constructor(options: { endpointFile: string; clientVersion: string; project: string; projectPath: string }) {
    this.#endpointFile = options.endpointFile;
    this.#clientVersion = options.clientVersion;
    this.#project = options.project;
    this.#projectPath = options.projectPath;
  }

  /** Connect if needed and return a project-scoped copy of the daemon state. */
  async state(): Promise<{ daemonVersion: string; tasks: Map<string, TaskInfo>; lastFrameAt: number } & Omit<Snapshot, 'tasks'>> {
    const connection = await this.#connect();
    return { daemonVersion: connection.daemonVersion, lastFrameAt: connection.lastFrameAt, tasks: new Map(connection.tasks), ...connection.snapshot };
  }

  async call<T = unknown>(method: Method, params: Record<string, unknown> = {}): Promise<T> {
    if (!Object.hasOwn(ALLOWED_METHODS, method)) {
      throw new BridgeError('internal', 'daemon method is not on the allowlist');
    }
    const connection = await this.#connect();
    return this.#send(connection, method, params) as Promise<T>;
  }

  /** Last line of defence: the daemon token never leaves in anything the bridge sends. */
  redactToken(text: string): string {
    return this.#token ? text.replaceAll(this.#token, '[REDACTED]') : text;
  }

  close(): void {
    this.#closed = true;
    this.#connection?.socket.close();
    this.#connection = undefined;
  }

  #send(connection: Connection, method: Method, params: Record<string, unknown>): Promise<unknown> {
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        connection.pending.delete(id);
        reject(lost(method, `Warpforge did not answer ${method} in time`));
      }, CALL_TIMEOUT_MS);
      connection.pending.set(id, { method, resolve, reject, timer });
      try {
        connection.socket.send(JSON.stringify({ id, method, params }));
      } catch {
        clearTimeout(timer);
        connection.pending.delete(id);
        reject(new BridgeError('daemon_unavailable', 'the connection to Warpforge is closed'));
      }
    });
  }

  #connect(): Promise<Connection> {
    if (this.#closed) return Promise.reject(new BridgeError('daemon_unavailable', 'the bridge is shutting down'));
    if (this.#connection?.socket.readyState === WebSocket.OPEN) return Promise.resolve(this.#connection);
    this.#connecting ??= this.#open().finally(() => { this.#connecting = undefined; });
    return this.#connecting;
  }

  // Reads the endpoint file every time: a restarted daemon has a new port and token.
  async #open(): Promise<Connection> {
    const endpoint = await readEndpoint(this.#endpointFile);
    this.#token = endpoint.token;
    const socket = new WebSocket(endpoint.url);
    const connection: Connection = {
      socket,
      pending: new Map(),
      tasks: new Map(),
      snapshot: { projects: [], agents: [] },
      daemonVersion: '',
      lastFrameAt: Date.now(),
    };
    let firstSnapshot: () => void = () => {};
    const snapshotArrived = new Promise<void>((resolve) => { firstSnapshot = resolve; });

    socket.addEventListener('message', (message) => {
      let frame: any;
      try { frame = JSON.parse(String(message.data)); } catch { return; }
      connection.lastFrameAt = Date.now();
      if (typeof frame.id === 'number') {
        const pending = connection.pending.get(frame.id);
        if (!pending) return;
        connection.pending.delete(frame.id);
        clearTimeout(pending.timer);
        if (frame.error) pending.reject(daemonError(frame.error));
        else pending.resolve(frame.result);
        return;
      }
      if (this.#apply(connection, frame)) firstSnapshot();
    });

    const dropped = new Promise<never>((_, reject) => {
      socket.addEventListener('close', () => {
        for (const pending of connection.pending.values()) {
          clearTimeout(pending.timer);
          pending.reject(lost(pending.method, 'the connection to Warpforge dropped'));
        }
        connection.pending.clear();
        if (this.#connection === connection) {
          this.#connection = undefined;
        }
        reject(new BridgeError('daemon_unavailable', 'Warpforge closed the connection'));
      });
    });
    dropped.catch(() => {});

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BridgeError('daemon_unavailable', 'timed out connecting to Warpforge')), CONNECT_TIMEOUT_MS);
    });

    const handshake = async () => {
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve());
        socket.addEventListener('error', () => reject(new BridgeError('daemon_unavailable', 'could not connect to Warpforge')));
      });
      socket.send(JSON.stringify({ auth: endpoint.token }));
      const hello = (await this.#send(connection, 'system.handshake', {
        client_version: this.#clientVersion,
        protocol_version: PROTOCOL_VERSION,
      })) as { protocolCompatible?: boolean; daemonVersion?: string };
      if (hello?.protocolCompatible !== true) {
        throw new BridgeError('daemon_unavailable', 'this Warpforge version speaks an incompatible protocol');
      }
      connection.daemonVersion = String(hello.daemonVersion ?? 'unknown');
      await this.#send(connection, 'state.subscribe', { topics: [] });
      await snapshotArrived;
      const project = connection.snapshot.projects.find((candidate) => candidate.name === this.#project);
      if (!project?.path) throw new BridgeError('refused', 'the approved project is not registered with a filesystem path');
      let actual: string;
      let expected: string;
      try {
        [actual, expected] = await Promise.all([realpath(project.path), realpath(this.#projectPath)]);
      } catch {
        throw new BridgeError('refused', 'the registered and approved project paths must both resolve');
      }
      if (actual !== expected) throw new BridgeError('refused', 'the registered project path differs from the approved path');
    };

    try {
      await Promise.race([handshake(), dropped, timeout]);
    } catch (error) {
      socket.close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    this.#connection = connection;
    return connection;
  }

  /** @returns true for a full snapshot */
  #apply(connection: Connection, frame: { event?: string; data?: any }): boolean {
    const data = frame.data;
    switch (frame.event) {
      case 'state.snapshot':
        connection.tasks.clear();
        for (const task of data.tasks ?? []) {
          if (task.project === this.#project) connection.tasks.set(task.id, task);
        }
        connection.snapshot = {
          projects: (data.projects ?? []).filter((project: { name?: string }) => project.name === this.#project),
          agents: data.agents ?? [],
        };
        return true;
      case 'task.created':
      case 'task.updated':
        if (data.project === this.#project) connection.tasks.set(data.id, data);
        else connection.tasks.delete(data.id);
        break;
      case 'task.removed':
        connection.tasks.delete(data.id);
        break;
      case 'agents.updated':
        connection.snapshot = { ...connection.snapshot, agents: data.agents ?? [] };
        break;
      case 'project.added':
        if (data.name === this.#project) connection.snapshot = { ...connection.snapshot, projects: [data] };
        break;
      case 'project.removed':
        if (data.name === this.#project) connection.snapshot = { ...connection.snapshot, projects: [] };
        break;
      case 'session.update':
        break;
    }
    return false;
  }
}

/** A write whose reply never came may or may not have happened. */
function lost(method: Method, message: string): BridgeError {
  return ALLOWED_METHODS[method] === 'write'
    ? new BridgeError('outcome_unknown', `${message}; read the current state before retrying`)
    : new BridgeError('daemon_unavailable', message);
}

function daemonError(error: { code?: string; message?: string }): BridgeError {
  const kind = error.code === 'not_found' ? 'not_found'
    : error.code === 'conflict' || error.code === 'permission_already_resolved' ? 'conflict'
    : 'daemon_error';
  return new BridgeError(kind, String(error.message ?? 'Warpforge refused the request'));
}
