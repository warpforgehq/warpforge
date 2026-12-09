// Queue a task in the native Factory. Everything Factory would silently replace
// (agents, model, base) is checked first and refused instead.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentConfig, WorkflowMeta } from '../daemon/types.ts';
import { BridgeError, invalid, notFound, refused } from '../errors.ts';
import { fingerprint, operationTag, type Operation } from '../state.ts';
import { projectGit } from '../view/changes.ts';
import { findBacklogItem } from './backlog.ts';
import { approved, args, reconcile, requireAtom, requireText, runnerStatus, type Context } from './context.ts';

export const AGENTS = ['codex', 'claude', 'opencode'];
export const REVIEWERS = ['codex', 'claude'];

interface CreateTask {
  operation_key: string;
  repository: string;
  base: string;
  title?: string;
  instructions?: string;
  workflow: string;
  implementer: string;
  reviewer: string;
  backlog_item_id?: string;
  model?: string;
}

const git = async (cwd: string, ...argv: string[]) => (await projectGit(cwd, ...argv)).trim();

function sameRepository(url: string, repository: string): boolean {
  const path = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)(.+)$/.exec(url)?.[1];
  return path?.replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase() === repository.toLowerCase();
}

/**
 * The approved checkout must be of the approved repository, and `base` must be
 * origin's default branch: Factory always forks its worktrees from there.
 */
async function checkRepository(context: Context) {
  const { config } = context;
  const origin = await git(config.project_path, 'remote', 'get-url', 'origin').catch(() => '');
  if (!sameRepository(origin, config.repository)) {
    throw refused('the registered project\'s origin does not match the approved repository');
  }
  const head = await git(config.project_path, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').catch(() => '');
  if (head !== `origin/${config.base}`) {
    throw refused(`Factory forks from origin's default branch, which is not recorded as ${config.base}; run \`git remote set-head origin -a\` in the project and check the configured base`);
  }
}

/**
 * A model pinned by the workflow file wins over the lead model, silently, and
 * `workflow.list` does not show models. Built-in workflows pin none.
 *
 * This reads lines, not YAML, and errs towards "pinned": any `model` key or
 * alias outside the plan, review and verify sections counts, wherever it is
 * written. Block text is skipped; text in quotes is not a key.
 */
export async function pinsModel(projectPath: string, workflow: string): Promise<boolean> {
  let text = '';
  for (const extension of ['yaml', 'yml']) {
    text ||= await readFile(join(projectPath, '.warpforge', 'workflows', `${workflow}.${extension}`), 'utf8').catch(() => '');
  }
  let section = '';
  let block = -1; // indentation of the line that opened a block of text
  return text.split('\n').some((raw) => {
    const indent = raw.length - raw.trimStart().length;
    if (block >= 0) {
      if (!raw.trim() || indent > block) return false;
      block = -1;
    }
    const line = raw.replace(/(^|\s)#.*$/, '');
    if (/:\s*[|>][-+0-9]*\s*$/.test(line)) block = indent;
    if (indent === 0) section = /^["']?([A-Za-z_]+)["']?\s*:/.exec(line)?.[1] ?? section;
    if (['plan', 'review', 'verify'].includes(section)) return false;
    const bare = line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, '""');
    return /["']model["']\s*:/.test(line) || /(^|[\s{,?])model\s*:/.test(bare) || /(^|\s)\?\s+model\b/.test(bare)
      || ((section === 'implement' || section === 'fix') && /<<\s*:|:\s*\*[\w-]+\s*($|[,}])/.test(bare));
  });
}

/** A workflow pins stage agents that win over the lead agent, so check the pair. */
export function checkWorkflow(meta: WorkflowMeta, implementer: string, reviewer: string): void {
  const id = meta.id;
  if (!meta.valid) throw refused(`workflow \`${id}\` is invalid`);
  const stages = meta.stages ?? [];
  if (stages.includes('verify')) {
    throw refused(`workflow \`${id}\` has a verify stage, which needs the project checkout and the desktop app`);
  }
  if (!stages.includes('review') || !stages.includes('implement')) {
    throw refused(`workflow \`${id}\` must implement and review with exactly one reviewer`);
  }
  stages.forEach((stage, index) => {
    const agent = meta.stageAgents?.[index] ?? implementer;
    const [role, wanted] = stage === 'review' ? ['reviews', reviewer] : [`runs ${stage}`, implementer];
    if (agent !== wanted) throw refused(`workflow \`${id}\` ${role} with ${agent}, not ${wanted}; choose another workflow or pair`);
  });
}

function checkModel(agent: AgentConfig & { lastModel?: string }, model: string): void {
  if (agent.lastModel === model) return;
  const selector = (agent.models ?? [] as unknown[]).map((o) => o as { id: string; name: string; category?: string; options?: { value: string }[] })
    .find((o) => o.category?.toLowerCase() !== 'model_config' && `${o.category ?? ''} ${o.id} ${o.name}`.toLowerCase().includes('model'));
  const offered = selector?.options?.map((choice) => choice.value) ?? [];
  if (!offered.includes(model)) {
    throw refused(offered.length
      ? `model \`${model}\` is not offered by agent ${agent.id}; offered: ${offered.join(', ')}`
      : `Warpforge lists no models for agent ${agent.id}, so the choice cannot be checked; omit model`);
  }
}

function parse(input: unknown, context: Context): CreateTask {
  const request = args<CreateTask>(input, {
    operation_key: 'string', repository: 'string', base: 'string', title: 'string', instructions: 'string',
    workflow: 'string', implementer: 'string', reviewer: 'string',
    backlog_item_id: 'string', model: 'string',
  }, ['operation_key', 'repository', 'base', 'workflow', 'implementer', 'reviewer']);
  const { config } = context;
  requireAtom(request.operation_key, 'operation_key');
  if (request.repository !== config.repository || request.base !== config.base) throw refused('unapproved repository or base');
  if (!config.workflows.includes(request.workflow)) {
    throw refused(`workflow \`${request.workflow.slice(0, 128)}\` is not enabled; enabled: ${config.workflows.join(', ')}`);
  }
  if (!AGENTS.includes(request.implementer)) throw invalid(`unsupported implementer; supported: ${AGENTS.join(', ')}`);
  if (!REVIEWERS.includes(request.reviewer)) throw invalid(`unsupported reviewer; supported: ${REVIEWERS.join(', ')}`);
  if (request.model !== undefined && (!request.model.trim() || request.model.length > 128)) throw invalid('invalid model');
  if (request.backlog_item_id !== undefined) {
    requireAtom(request.backlog_item_id, 'backlog_item_id');
    if (request.title?.trim() || request.instructions?.trim()) {
      throw invalid('a task linked to a backlog item takes its title and instructions from the item; omit them');
    }
  } else {
    requireText(request.title ?? '', 'title', 140);
    if (/[\r\n]/.test(request.title!)) throw invalid('title must be one line');
    requireText(request.instructions ?? '', 'instructions', 16_000);
  }
  return request;
}

export async function createTask(context: Context, input: unknown) {
  if (input && typeof input === 'object' && !Array.isArray(input) && Object.hasOwn(input, 'authorize_draft')) {
    throw refused('Draft PR delivery is not supported by this bridge');
  }
  const request = parse(input, context);
  const { config, daemon, state } = context;
  const key = request.operation_key;
  const print = fingerprint(request as unknown as Record<string, unknown>);

  return context.exclusive(async () => {
    const live = await approved(context);
    await reconcile(context, live.tasks);
    const existing = state.get(key);
    if (existing && (existing.fingerprint !== print || existing.project !== config.project || existing.repository !== config.repository)) {
      throw new BridgeError('conflict', 'this operation key is already bound to different parameters');
    }
    if (existing?.task_id) return { task_id: existing.task_id, replayed: true };
    const tag = operationTag(config.project, key);
    if ([...live.tasks.values()].some((task) => task.tags.includes(tag))) {
      throw new BridgeError('conflict', 'a task already exists for this operation key but the bridge has no record of it; use a new key only if a second task is wanted');
    }
    if (existing) {
      throw new BridgeError('outcome_unknown', 'a previous task creation may have succeeded but is not visible in Warpforge yet; retry with the same operation_key after it appears');
    }

    await checkRepository(context);
    const { workflows } = await daemon.call<{ workflows: WorkflowMeta[] }>('workflow.list', { project: config.project });
    const meta = workflows.find((workflow) => workflow.id === request.workflow);
    if (!meta) throw refused(`workflow \`${request.workflow}\` does not exist in the approved project`);
    checkWorkflow(meta, request.implementer, request.reviewer);
    for (const id of new Set([request.implementer, request.reviewer])) {
      if (!live.agents.some((agent) => agent.id === id && agent.enabled)) throw refused(`agent ${id} is not enabled in Warpforge`);
    }
    if (request.model !== undefined) {
      checkModel(live.agents.find((a) => a.id === request.implementer)!, request.model);
      if (await pinsModel(config.project_path, request.workflow)) {
        throw refused(`workflow \`${request.workflow}\` pins its own model for the implement or fix stage; omit model`);
      }
    }

    let prompt = `${request.title?.trim()}\n\n${request.instructions}`;
    if (request.backlog_item_id) {
      const item = await findBacklogItem(context, request.backlog_item_id);
      if (!item) throw notFound('backlog item not found');
      if (['in_progress', 'waiting', 'done', 'cancelled'].includes(item.status)) {
        throw refused(`this backlog item is ${item.status}; set it to todo before running it`);
      }
      const { entries } = await runnerStatus(context);
      if (entries.some((entry) => entry.itemId === item.id)) throw refused('this backlog item already has a Factory task');
      prompt = (await daemon.call<{ prompt: string }>('runner.brief', { project: config.project, item_id: item.id })).prompt;
    }

    const operation: Operation = {
      fingerprint: print,
      repository: config.repository,
      project: config.project,
      ...(request.backlog_item_id ? { backlog_item_id: request.backlog_item_id } : {}),
    };
    // Recorded first: if the reply is lost, the tag finds the task again.
    await state.put(key, operation);
    let created: { taskId: string };
    try {
      created = await daemon.call('task.create', {
        project: config.project,
        prompt,
        agent: request.implementer,
        tags: ['external-mcp', tag],
        workflow: request.workflow,
        include_runtime_context: false,
        default_model: request.model ?? null,
        backlog_item_id: request.backlog_item_id ?? null,
        factory: { deliver: false, runLocation: 'worktree' },
      });
    } catch (error) {
      // A refusal created nothing, so the key stays free for a corrected call.
      if (!(error instanceof BridgeError) || error.kind !== 'outcome_unknown') await state.remove(key);
      throw error;
    }
    await state.put(key, { ...operation, task_id: created.taskId });
    return { task_id: created.taskId, replayed: false };
  });
}
