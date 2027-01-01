/**
 * The workflow the lead starts as a sub-task: the settings page goes through
 * a review loop of its own while the other two sub-agents work.
 */
import type { OrchNodeInfo, TaskInfo, WorkflowRunInfo } from "@app/protocol";

import { card, say, tool } from "../beats";
import type { Beat } from "../types";
import { T0, task } from "../world";

export const LEAD_TASK_ID = "tsk_rate_limit";
export const WORKFLOW_ID = "tsk_rate_limit_page";
export const PAGE_PATH = "web/src/settings/RateLimits.tsx";
const BUILD_ID = "tsk_rate_limit_page_implement";
const REVIEW_ID = "tsk_rate_limit_page_review";
const FIX_ID = "tsk_rate_limit_page_fix";
const TITLE = "Rate-limit settings page";

const stageTask = (id: string, stage: string, agent: string): TaskInfo =>
  task({
    agent,
    id,
    parentTaskId: WORKFLOW_ID,
    prompt: `${stage} stage of ${TITLE}`,
    status: "running",
    tags: ["workflow-stage"],
    title: `${stage} · ${TITLE}`,
  });

const build = stageTask(BUILD_ID, "implement", "claude");
const review = stageTask(REVIEW_ID, "review", "codex");
const fix = stageTask(FIX_ID, "fix", "claude");

const node = (id: string, kind: OrchNodeInfo["kind"], agent: string, taskId: string): OrchNodeInfo =>
  ({ agent, id, kind, status: "running", taskId });

const NODES: OrchNodeInfo[] = [
  node("implement", "implement", "claude", BUILD_ID),
  node("reviewer (codex), round 1/3", "review", "codex", REVIEW_ID),
  node("fix (round 1)", "fix", "claude", FIX_ID),
  node("reviewer (codex), round 2/3", "review", "codex", REVIEW_ID),
];

function workflowAt(run: Partial<WorkflowRunInfo>, done: number, over: Partial<TaskInfo> = {}): TaskInfo {
  const shown = NODES.slice(0, run.stage === "done" ? done : done + 1);
  return {
    ...task({
      id: WORKFLOW_ID,
      parentTaskId: LEAD_TASK_ID,
      prompt: "Add a settings page where a tenant admin sees and changes the limit.",
      status: "running",
      tags: ["workflow:review-loop"],
      title: TITLE,
    }),
    orchestrationGraph: {
      goal: "Review loop",
      id: WORKFLOW_ID,
      nodes: shown.map((entry, index) =>
        index < done ? { ...entry, status: "complete" } : entry,
      ),
    },
    updatedAt: T0 + 1000 * (1 + done),
    workflowRun: {
      maxRounds: 3,
      round: 0,
      stage: "implement",
      workflowId: "review-loop",
      workflowName: "Review loop",
      ...run,
    },
    ...over,
  };
}

const BUILDER = { agent: "claude", label: "implement", taskId: BUILD_ID };
const REVIEWER = { agent: "codex", label: "reviewer (codex)", taskId: REVIEW_ID };
const FIXER = { agent: "claude", label: "fix (round 1)", taskId: FIX_ID };

const settle = (stage: TaskInfo, after: number): Beat[] => [
  { after, event: say(stage.id, { kind: "turn_ended", stop_reason: "end_turn" }) },
  { after: 0, event: { data: { ...stage, status: "done" }, event: "task.updated" } },
];

/** The lead's call: the workflow and its first stage appear in the tree. */
export const startWorkflow: Beat[] = [
  { after: 400, event: { data: workflowAt({}, 0), event: "task.created" } },
  {
    after: 0,
    event: card(WORKFLOW_ID, "workflow_started", "Workflow started: Review loop", "info", {
      detail: "**Stages:** implement → review → fix  \n**Review limit:** 3 round(s)",
    }),
  },
  { after: 300, event: { data: build, event: "task.created" } },
  {
    after: 0,
    event: card(WORKFLOW_ID, "stage_started", "Implement started", "running", {
      agents: [BUILDER],
      stage: "implement",
    }),
  },
  { after: 200, event: tool(BUILD_ID, "p1", `Write ${PAGE_PATH}`, "edit", "in_progress") },
];

/** The rest of the run: a finding, a fix, and an approval. */
export const finishWorkflow: Beat[] = [
  { after: 900, event: tool(BUILD_ID, "p1", `Write ${PAGE_PATH}`, "edit", "completed") },
  {
    after: 0,
    event: say(WORKFLOW_ID, {
      additions: 14,
      deletions: 0,
      kind: "file_edit",
      path: PAGE_PATH,
      tool_call_id: "p1",
    }),
  },
  ...settle(build, 200),
  {
    after: 100,
    event: card(WORKFLOW_ID, "agent_output", "Implement completed", "success", {
      agents: [BUILDER],
      detail: "Admins can see the current limit and change it.",
      stage: "implement",
    }),
  },
  { after: 500, event: { data: workflowAt({ round: 1, stage: "review" }, 1), event: "task.updated" } },
  { after: 0, event: { data: review, event: "task.created" } },
  {
    after: 100,
    event: card(WORKFLOW_ID, "stage_started", "Review round 1/3 started", "running", {
      agents: [REVIEWER],
      stage: "review",
    }),
  },
  ...settle(review, 1600),
  {
    after: 0,
    event: card(WORKFLOW_ID, "review_result", "reviewer (codex): changes requested", "warning", {
      agents: [REVIEWER],
      detail: `1. [medium] \`${PAGE_PATH}:9\` — the form accepts 0, which locks the tenant out of its own API`,
      stage: "review",
    }),
  },
  {
    after: 900,
    event: {
      data: workflowAt({ round: 1, stage: "fix", verdict: "request_changes" }, 2),
      event: "task.updated",
    },
  },
  { after: 0, event: { data: fix, event: "task.created" } },
  {
    after: 100,
    event: card(WORKFLOW_ID, "stage_started", "Fix started", "running", {
      agents: [FIXER],
      stage: "fix",
    }),
  },
  {
    after: 1200,
    event: say(WORKFLOW_ID, {
      additions: 1,
      deletions: 1,
      kind: "file_edit",
      path: PAGE_PATH,
      tool_call_id: "p2",
    }),
  },
  ...settle(fix, 200),
  {
    after: 0,
    event: card(WORKFLOW_ID, "agent_output", "Fix completed", "success", {
      agents: [FIXER],
      stage: "fix",
    }),
  },
  { after: 400, event: { data: workflowAt({ round: 2, stage: "review" }, 3), event: "task.updated" } },
  { after: 0, event: { data: review, event: "task.updated" } },
  ...settle(review, 1100),
  {
    after: 0,
    event: card(WORKFLOW_ID, "review_result", "reviewer (codex): approved", "success", {
      agents: [REVIEWER],
      stage: "review",
    }),
  },
  {
    after: 300,
    event: {
      data: workflowAt({ round: 2, stage: "done", verdict: "approve" }, 4, {
        filesChanged: 1,
        status: "done",
      }),
      event: "task.updated",
    },
  },
  {
    after: 0,
    event: card(
      WORKFLOW_ID,
      "workflow_finished",
      "Workflow Review loop finished after 2 review round(s).",
      "success",
    ),
  },
];
