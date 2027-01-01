import type { DaemonEvent, SessionUpdate, WorkflowEventAgent } from "@app/protocol";

export const say = (taskId: string, update: SessionUpdate): DaemonEvent => ({
  data: { task_id: taskId, update },
  event: "session.update",
});

export const tool = (
  taskId: string,
  id: string,
  title: string,
  kind: string,
  status: "pending" | "in_progress" | "completed",
): DaemonEvent =>
  say(taskId, { kind: "tool_call", status, title, tool_call_id: id, tool_kind: kind });

type Card = Extract<SessionUpdate, { kind: "workflow_event" }>;

/**
 * A workflow card in the conversation of the task that runs the workflow.
 * @param taskId The workflow's own task.
 * @param event What happened.
 * @param title The card's heading.
 * @param tone Its colour.
 * @param extra The agents, text and stage it carries.
 * @returns The event that appends it.
 */
export const card = (
  taskId: string,
  event: Card["event"],
  title: string,
  tone: Card["tone"],
  extra: { agents?: WorkflowEventAgent[]; detail?: string; stage?: Card["stage"] } = {},
): DaemonEvent => say(taskId, { agents: [], kind: "workflow_event", ...extra, event, title, tone });
