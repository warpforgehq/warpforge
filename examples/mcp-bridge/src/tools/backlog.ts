// The approved project's native Backlog. The project is never an argument.
import type { BacklogItem, BacklogPage } from '../daemon/types.ts';
import { BridgeError, invalid, notFound, refused } from '../errors.ts';
import { approved, args, ownedOperations, requireAtom, runnerStatus, type Context } from './context.ts';

export const STATUSES = ['todo', 'in_progress', 'waiting', 'done', 'cancelled'];
export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];

const itemView = (item: BacklogItem) => ({
  item_id: item.id,
  number: item.number,
  title: item.title,
  body: item.body,
  status: item.status,
  priority: item.priority,
  task_id: item.taskId ?? null,
  created_at: item.createdAt,
  updated_at: item.updatedAt,
});

async function page(context: Context, query: Record<string, unknown>): Promise<BacklogPage> {
  await approved(context);
  const result = await context.daemon.call<BacklogPage>('backlog.list', {
    project: context.config.project, sort_by: 'number', sort_desc: false, ...query,
  });
  return { ...result, items: result.items.filter((item) => item.project === context.config.project) };
}

async function find(context: Context, search: string, match: (item: BacklogItem) => boolean): Promise<BacklogItem | undefined> {
  for (let number = 0; number < 100; number += 1) {
    const result = await page(context, { page: number, page_size: 100, search });
    const item = result.items.find(match);
    if (item) return item;
    if (!result.hasNextPage) return undefined;
  }
  throw new BridgeError('internal', 'the backlog is too large to search');
}

/** An id from another project reads as absent. */
export const findBacklogItem = (context: Context, id: string) => find(context, '', (item) => item.id === id);

const titled = (context: Context, title: string) =>
  find(context, title.trim(), (item) => item.title.trim().toLowerCase() === title.trim().toLowerCase());

function checkFields(request: { title?: string; body?: string; status?: string; priority?: string }) {
  const { title, body, status, priority } = request;
  if (title !== undefined && (!title.trim() || Array.from(title.trim()).length > 140 || /[\r\n]/.test(title))) {
    throw invalid('title must be one line of 1 to 140 characters');
  }
  if (body !== undefined && Array.from(body).length > 16_000) throw invalid('body is too long');
  if (status !== undefined && !STATUSES.includes(status)) throw invalid(`status must be one of ${STATUSES.join(', ')}`);
  if (priority !== undefined && !PRIORITIES.includes(priority)) throw invalid(`priority must be one of ${PRIORITIES.join(', ')}`);
}

export async function listBacklogTasks(context: Context, input: unknown) {
  const request = args<{ status?: string; priority?: string; search?: string; page?: number; page_size?: number }>(
    input, { status: 'string', priority: 'string', search: 'string', page: 'integer', page_size: 'integer' },
  );
  checkFields({ status: request.status, priority: request.priority } as never);
  const size = request.page_size ?? 50;
  const number = request.page ?? 0;
  if (size < 1 || size > 100 || number < 0 || (request.search?.length ?? 0) > 200) throw invalid('invalid page, page_size or search');
  const result = await page(context, {
    page: number, page_size: size, search: request.search ?? '',
    status: request.status ?? null, priority: request.priority ?? null,
  });
  return {
    items: result.items.map(itemView),
    page: result.page,
    page_size: result.pageSize,
    total: result.total,
    has_next_page: result.hasNextPage,
  };
}

export async function getBacklogTask(context: Context, input: unknown) {
  const { item_id } = args<{ item_id: string }>(input, { item_id: 'string' }, ['item_id']);
  const item = await findBacklogItem(context, requireAtom(item_id, 'item_id'));
  if (!item) throw notFound('backlog item not found');
  return { item: itemView(item) };
}

export async function createBacklogTask(context: Context, input: unknown) {
  const request = args<{ title: string; body?: string; status?: string; priority?: string }>(
    input, { title: 'string', body: 'string', status: 'string', priority: 'string' }, ['title'],
  );
  checkFields(request);
  const title = request.title.trim();
  const body = request.body ?? '';
  return context.exclusive(async () => {
    const existing = await titled(context, title);
    if (existing) {
      if (existing.body === body) return { item: itemView(existing), replayed: true };
      throw new BridgeError('conflict', 'a backlog item with this title already exists with different content; use update_backlog_task');
    }
    const item = await context.daemon.call<BacklogItem>('backlog.create', {
      project: context.config.project, title, body,
      status: request.status ?? '', priority: request.priority ?? '', source: 'local',
    });
    return { item: itemView(item), replayed: false };
  });
}

export async function updateBacklogTask(context: Context, input: unknown) {
  const request = args<{ item_id: string; title?: string; body?: string; status?: string; priority?: string }>(
    input, { item_id: 'string', title: 'string', body: 'string', status: 'string', priority: 'string' }, ['item_id'],
  );
  requireAtom(request.item_id, 'item_id');
  const { item_id, title, body, status, priority } = request;
  if ([title, body, status, priority].every((value) => value === undefined)) {
    throw invalid('nothing to update: give title, body, status or priority');
  }
  checkFields(request);
  return context.exclusive(async () => {
    // The native update does not check the project, so ownership is established first.
    const found = await findBacklogItem(context, item_id);
    if (!found) throw notFound('backlog item not found');
    // Factory acts on an item's status: cancelling one would delete its queued task.
    // A queued item has no taskId yet; its Factory entry says which task it will run as.
    const entry = (await runnerStatus(context)).entries.find((candidate) => candidate.itemId === found.id);
    const taskId = found.taskId ?? entry?.taskId;
    if (taskId && !ownedOperations(context).some((operation) => operation.task_id === taskId)) {
      throw refused('this item belongs to a Factory task the bridge did not create; change it in the Warpforge app');
    }
    if (title !== undefined) {
      const other = await titled(context, title);
      if (other && other.id !== item_id) throw new BridgeError('conflict', 'another backlog item already has this title');
    }
    const item = await context.daemon.call<BacklogItem>('backlog.update', {
      item_id, project: context.config.project,
      title: title?.trim() ?? null, body: body ?? null, status: status ?? null, priority: priority ?? null,
    });
    return { item: itemView(item) };
  });
}
