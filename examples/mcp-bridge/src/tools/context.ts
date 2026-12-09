import { realpath } from 'node:fs/promises';
import type { DaemonClient } from '../daemon/client.ts';
import type { RunnerStatus, TaskInfo } from '../daemon/types.ts';
import { atom, type Config } from '../config.ts';
import { invalid, notFound, refused } from '../errors.ts';
import { operationTag, type Operation, type State } from '../state.ts';

export interface Context {
  config: Config;
  daemon: DaemonClient;
  state: State;
  /** Messages already handed to a session's current turn, so a retry is not sent twice. */
  sent: Set<string>;
  /** Runs one critical section at a time, so retries cannot interleave. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
}

export function createExclusive(): Context['exclusive'] {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>) => {
    const result = tail.then(work, work);
    tail = result.catch(() => {});
    return result;
  };
}

type Field = 'string' | 'boolean' | 'integer';

/** Reject unknown fields and wrong types before anything reaches Warpforge. */
export function args<T>(input: unknown, fields: Record<string, Field>, required: string[] = []): T {
  const value = input ?? {};
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('arguments must be an object');
  for (const [name, item] of Object.entries(value as object)) {
    if (!Object.hasOwn(fields, name)) throw invalid(`unknown argument: ${name.slice(0, 64)}`);
    const type = fields[name];
    const ok = type === 'integer' ? Number.isInteger(item) : typeof item === type;
    if (!ok) throw invalid(`argument ${name} must be a ${type}`);
    if (typeof item === 'string' && item.includes('\0')) throw invalid(`argument ${name} contains a null byte`);
  }
  for (const name of required) {
    if (!Object.hasOwn(value as object, name)) throw invalid(`missing argument: ${name}`);
  }
  return value as T;
}

export function requireAtom(value: string, name: string): string {
  if (!atom(value)) throw invalid(`invalid ${name}`);
  return value;
}

export function requireText(value: string, name: string, max: number): string {
  if (!value.trim() || Array.from(value).length > max) throw invalid(`${name} must be 1 to ${max} characters`);
  return value;
}

/**
 * The live state, once the project's name is confirmed to still mean the
 * approved folder: a re-registered name must expose nothing.
 */
export async function approved(context: Context) {
  const live = await context.daemon.state();
  const { project, project_path } = context.config;
  const registered = live.projects.find((candidate) => candidate.name === project);
  if (!registered) throw refused('register the approved project in Warpforge');
  let actual: string;
  let expected: string;
  try {
    [actual, expected] = await Promise.all([realpath(registered.path), realpath(project_path)]);
  } catch {
    throw refused('the registered and approved project paths must both resolve');
  }
  if (actual !== expected) throw refused('the registered project path differs from the approved path');
  return live;
}

/** Adopt tasks whose create reply was lost, by the tag the bridge gave them. */
export async function reconcile(context: Context, tasks: Map<string, TaskInfo>): Promise<void> {
  for (const [key, operation] of context.state.entries()) {
    if (operation.task_id || operation.project !== context.config.project) continue;
    const tag = operationTag(operation.project, key);
    const found = [...tasks.values()].find((task) => task.project === operation.project && task.tags.includes(tag));
    if (found) await context.state.put(key, { ...operation, task_id: found.id });
  }
}

const mine = (context: Context, operation: Operation) =>
  operation.repository === context.config.repository && operation.project === context.config.project;

export function ownedOperations(context: Context): (Operation & { task_id: string })[] {
  return context.state.entries()
    .map(([, operation]) => operation)
    .filter((o): o is Operation & { task_id: string } => !!o.task_id && mine(context, o));
}

/** Every refusal reads the same, so ids of other tasks cannot be probed. */
export async function owned(context: Context, taskId: string) {
  requireAtom(taskId, 'task_id');
  const live = await approved(context);
  await reconcile(context, live.tasks);
  const [key, operation] = context.state.entries().find(([, candidate]) => candidate.task_id === taskId) ?? [];
  const task = live.tasks.get(taskId);
  if (!key || !operation || !mine(context, operation)
    || (task && (task.project !== context.config.project
      || !task.tags.includes(operationTag(operation.project, key))))) {
    throw notFound('external task not found');
  }
  return { operation, task, live };
}

export const runnerStatus = (context: Context) =>
  context.daemon.call<RunnerStatus>('runner.status', { project: context.config.project });
