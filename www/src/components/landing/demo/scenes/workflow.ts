import type { OrchNodeInfo, TaskInfo, WorkflowRunInfo } from "@app/protocol";

import { say } from "./beats";
import type { Beat } from "./types";
import { T0, task } from "./world";

type StageKind = OrchNodeInfo["kind"];

/**
 * The task a workflow opens for one of its stages, in the workflow's checkout.
 * @param parent The workflow's own task.
 * @param id The stage task's id.
 * @param kind The stage.
 * @param agent Who runs it.
 * @returns The task as it starts.
 */
export const stageTask = (parent: TaskInfo, id: string, kind: StageKind, agent: string): TaskInfo =>
  task({
    agent,
    id,
    parentTaskId: parent.id,
    prompt: `${kind} stage of ${parent.title}`,
    status: "running",
    tags: ["workflow-stage"],
    title: `${kind} · ${parent.title}`,
    worktree: parent.worktree,
  });

/**
 * A running node of the workflow's graph.
 * @param id The node's label.
 * @param kind The stage.
 * @param stage The stage's task.
 * @returns The graph node.
 */
export const node = (id: string, kind: StageKind, stage: TaskInfo): OrchNodeInfo => ({
  agent: stage.agent,
  id,
  kind,
  status: "running",
  taskId: stage.id,
});

interface Workflow {
  /** The workflow's own task, before the run. */
  parent: TaskInfo;
  id: string;
  name: string;
  /** The graph's nodes, in the order they run. */
  nodes: OrchNodeInfo[];
}

/**
 * A workflow's own task as the daemon reports it while the run advances.
 * @param workflow The task, the workflow it runs and its graph.
 * @returns A function giving the full task at one point of the run, as `task.updated` carries it.
 */
export const workflowAt =
  ({ parent, id, name, nodes }: Workflow) =>
  /**
   * @param run The workflow run's state at this point.
   * @param done How many graph nodes have completed.
   * @param over Any other fields of the task that changed.
   * @returns The full task.
   */
  (run: Partial<WorkflowRunInfo>, done: number, over: Partial<TaskInfo> = {}): TaskInfo => ({
    ...parent,
    orchestrationGraph: {
      goal: name,
      id: parent.id,
      nodes: nodes
        .slice(0, run.stage === "done" ? done : done + 1)
        .map((entry, index) => (index < done ? { ...entry, status: "complete" } : entry)),
    },
    status: "running",
    // Each stage change touches the task, which is what refetches its diff.
    updatedAt: T0 + 1000 * (1 + done * 10 + (run.round ?? 0)),
    workflowRun: {
      maxRounds: 3,
      round: 0,
      stage: "implement",
      workflowId: id,
      workflowName: name,
      ...run,
    },
    ...over,
  });

/**
 * A stage's agent ends its turn and its task is done.
 * @param stage The stage's task.
 * @param after Milliseconds before the turn ends.
 * @param pause Milliseconds from there to the task being done.
 * @returns Both beats.
 */
export const settle = (stage: TaskInfo, after: number, pause = 0): Beat[] => [
  { after, event: say(stage.id, { kind: "turn_ended", stop_reason: "end_turn" }) },
  { after: pause, event: { data: { ...stage, status: "done" }, event: "task.updated" } },
];
