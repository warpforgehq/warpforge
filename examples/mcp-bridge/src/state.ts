// The only state the bridge owns: which task each external operation key made.
// It is also the authorization list: tasks not recorded here are invisible.
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, open, readFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import lockfile from 'proper-lockfile';

export interface Operation {
  fingerprint: string;
  /** Absent between asking Warpforge to create the task and learning its id. */
  task_id?: string;
  repository: string;
  project: string;
  backlog_item_id?: string;
}

/** Marks the task in Warpforge, so a create whose reply was lost can be found again. */
export const operationTag = (project: string, key: string) =>
  `warpforge-mcp:${createHash('sha256').update(`${project}\n${key}`).digest('hex').slice(0, 24)}`;

export const fingerprint = (value: Record<string, unknown>) =>
  createHash('sha256')
    .update(JSON.stringify(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex');

export class State {
  static #loaded = new Map<string, State>();
  static #loading = new Map<string, Promise<State>>();
  #path: string;
  #operations: Map<string, Operation>;
  #release: (() => Promise<void>) | undefined;
  #saving: Promise<void> = Promise.resolve();
  #closed = false;
  #closing: Promise<void> | undefined;

  private constructor(path: string, operations: Map<string, Operation>, release: () => Promise<void>) {
    this.#path = path;
    this.#operations = operations;
    this.#release = release;
  }

  /** A damaged file is an error: starting empty could create tasks twice. */
  static async load(path: string): Promise<State> {
    const loaded = this.#loaded.get(path);
    if (loaded) return loaded;
    const inflight = this.#loading.get(path);
    if (inflight) return inflight;
    const opening = this.#open(path);
    this.#loading.set(path, opening);
    try {
      const state = await opening;
      this.#loaded.set(path, state);
      return state;
    } finally {
      this.#loading.delete(path);
    }
  }

  static async closeAll(): Promise<void> {
    await Promise.all([...this.#loaded.values()].map((state) => state.close()));
  }

  static async #open(path: string): Promise<State> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    let release: () => Promise<void>;
    try {
      release = await lockfile.lock(path, { realpath: false, stale: 5_000, update: 2_000, retries: 0 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw new Error('bridge state file is already owned by another process');
      throw error;
    }
    try {
      let text: string;
      try {
        const info = await lstat(path);
        if (!info.isFile()) throw new Error('bridge state path must be a regular file');
        text = await readFile(path, 'utf8');
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new State(path, new Map(), release);
        throw error;
      }
      const data = JSON.parse(text) as { version?: number; operations?: Record<string, Operation> };
      if (data.version !== 2) {
        throw new Error(`unsupported bridge state journal version ${String(data.version)}. Preserve this file and configure a separate state_file for new tasks`);
      }
      if (!data.operations || typeof data.operations !== 'object' || Array.isArray(data.operations)) {
        throw new Error('invalid bridge state journal. Preserve this file and resolve it before restarting');
      }
      await chmod(path, 0o600);
      return new State(path, new Map(Object.entries(data.operations)), release);
    } catch (error) {
      await release();
      throw error;
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#closing ??= (async () => {
      await this.#saving;
      const release = this.#release;
      this.#release = undefined;
      State.#loaded.delete(this.#path);
      if (release) await release();
    })();
    return this.#closing;
  }

  get(key: string): Operation | undefined {
    return this.#operations.get(key);
  }

  entries(): [string, Operation][] {
    return [...this.#operations];
  }

  async put(key: string, operation: Operation): Promise<void> {
    if (this.#closed) throw new Error('bridge state is closed');
    this.#operations.set(key, operation);
    await this.#save();
  }

  async remove(key: string): Promise<void> {
    if (this.#closed) throw new Error('bridge state is closed');
    this.#operations.delete(key);
    await this.#save();
  }

  #save(): Promise<void> {
    const write = async () => {
      await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
      const temporary = `${this.#path}.tmp`;
      const file = await open(temporary, 'w', 0o600);
      try {
        await file.chmod(0o600);
        await file.writeFile(JSON.stringify({ version: 2, operations: Object.fromEntries(this.#operations) }, null, 2));
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, this.#path);
    };
    this.#saving = this.#saving.then(write, write);
    return this.#saving;
  }
}
