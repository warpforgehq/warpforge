/**
 * The run, as a list of daemon events with the delay before each.
 *
 * Every entry is a real `DaemonEvent`: the demo pushes them through
 * `daemon.demoEvent`, which runs the app's own reducer. So the transcript
 * folds tool calls, stamps their durations and coalesces text exactly as it
 * does against a live daemon — the animation is the app updating, not a
 * timeline of CSS classes.
 */
import { say, tool } from "../beats";
import type { Beat } from "../types";
import { apiTask, diff, LEAD_TASK_ID, leadTask, testTask } from "./fixtures";
import { finishWorkflow, PAGE_PATH, startWorkflow, WORKFLOW_ID } from "./workflow";

const STEPS = [
  { content: "Token-bucket middleware, keyed per tenant", priority: "high" },
  { content: "Wire it into the public router", priority: "medium" },
  { content: "Cover burst, refill and tenant isolation", priority: "medium" },
  { content: "Settings page, through a review loop", priority: "medium" },
  { content: "Document the limit and the 429 contract", priority: "low" },
] as const;

const plan = (statusOf: (index: number) => "completed" | "in_progress" | "pending") =>
  say(LEAD_TASK_ID, {
    kind: "plan",
    entries: STEPS.map((step, index) => ({ ...step, status: statusOf(index) })),
  });

const row = (taskId: string) => `[data-task-id="${taskId}"]`;

export const script: Beat[] = [
  {
    after: 600,
    event: say(LEAD_TASK_ID, {
      kind: "user_message",
      text: "Add per-tenant rate limiting to the public API, with tests, docs and a settings page.",
    }),
  },
  {
    after: 700,
    event: { data: { ...leadTask, status: "running" }, event: "task.updated" },
  },
  {
    after: 500,
    event: say(LEAD_TASK_ID, {
      kind: "agent_thought",
      text: "Three independent pieces. The middleware and its tests are small, one agent each. The settings page is user-facing, so it should go through a review loop.",
    }),
  },
  { after: 900, event: tool(LEAD_TASK_ID, "t1", "Search “rate limit”", "search", "in_progress") },
  { after: 800, event: tool(LEAD_TASK_ID, "t1", "Search “rate limit”", "search", "completed") },
  {
    after: 300,
    event: plan((index) => (index === 0 ? "in_progress" : "pending")),
  },

  // The orchestrator delegates: two sub-agents and a workflow appear in the
  // task tree and the agent switcher, all from these events.
  { after: 900, event: { data: apiTask, event: "task.created" } },
  { after: 400, event: { data: testTask, event: "task.created" } },
  {
    after: 400,
    event: say(LEAD_TASK_ID, {
      kind: "agent_text",
      text: "Delegating: **Claude** takes the middleware, **Codex** writes the suite, and the settings page runs as a **Review loop** workflow. I'll check all three before anything is staged.",
    }),
  },
  ...startWorkflow,
  // Sub-agent conversations — so switching to them isn't empty
  { after: 400, event: say(apiTask.id, { kind: "agent_text", text: "On it — implementing token-bucket middleware and wiring it into the router." }) },
  { after: 300, event: tool(apiTask.id, "t-api-1", "Write rate-limit.ts", "edit", "in_progress") },
  { after: 600, event: tool(apiTask.id, "t-api-1", "Write rate-limit.ts", "edit", "completed") },
  { after: 200, event: say(apiTask.id, { kind: "agent_text", text: "Middleware done. The router uses `rateLimit()`, sized by each tenant's saved limit." }) },
  { after: 400, event: say(testTask.id, { kind: "agent_text", text: "Covering burst, refill and tenant isolation." }) },
  { after: 300, event: tool(testTask.id, "t-test-1", "Write rate-limit.test.ts", "edit", "in_progress") },
  { after: 700, event: tool(testTask.id, "t-test-1", "Write rate-limit.test.ts", "edit", "completed") },
  { after: 200, event: say(testTask.id, { kind: "agent_text", text: "Tests added — refill after window covered." }) },

  // Into the workflow while it reviews its own work, then back to the lead.
  { after: 900, press: row(WORKFLOW_ID) },
  { after: 600, event: say(LEAD_TASK_ID, { kind: "agent_text", text: "\n\nBoth sub-agents are done. Waiting for the workflow's review." }) },
  ...finishWorkflow,
  { after: 1800, press: row(LEAD_TASK_ID) },

  {
    after: 900,
    event: tool(LEAD_TASK_ID, "t2", "Write api/src/middleware/rate-limit.ts", "edit", "in_progress"),
  },
  {
    after: 1100,
    event: tool(LEAD_TASK_ID, "t2", "Write api/src/middleware/rate-limit.ts", "edit", "completed"),
  },
  {
    after: 200,
    event: say(LEAD_TASK_ID, {
      kind: "file_edit",
      additions: 24,
      deletions: 0,
      path: "api/src/middleware/rate-limit.ts",
      tool_call_id: "t2",
    }),
  },
  {
    after: 600,
    event: say(LEAD_TASK_ID, {
      kind: "file_edit",
      additions: 2,
      deletions: 0,
      path: "api/src/router.ts",
      tool_call_id: "t3",
    }),
  },

  // A permission gate: the run pauses on the visitor's screen the way it does
  // on yours, then resolves.
  {
    after: 800,
    event: say(LEAD_TASK_ID, {
      kind: "permission_request",
      options: ["Allow once", "Always allow", "Reject"],
      request_id: "p1",
      title: "Run `bun test api/test/rate-limit.test.ts`",
    }),
  },
  {
    after: 1600,
    event: say(LEAD_TASK_ID, {
      kind: "permission_resolved",
      outcome: "Always allow",
      request_id: "p1",
    }),
  },
  { after: 400, event: tool(LEAD_TASK_ID, "t4", "bun test", "execute", "in_progress") },
  { after: 1400, event: tool(LEAD_TASK_ID, "t4", "bun test", "execute", "completed") },

  {
    after: 400,
    event: say(LEAD_TASK_ID, {
      kind: "file_edit",
      additions: 8,
      deletions: 0,
      path: "api/test/rate-limit.test.ts",
      tool_call_id: "t5",
    }),
  },
  {
    after: 400,
    event: say(LEAD_TASK_ID, {
      kind: "file_edit",
      additions: 2,
      deletions: 1,
      path: "docs/api/limits.md",
      tool_call_id: "t6",
    }),
  },
  {
    after: 300,
    event: say(LEAD_TASK_ID, {
      kind: "file_edit",
      additions: 14,
      deletions: 0,
      path: PAGE_PATH,
      tool_call_id: "t7",
    }),
  },

  { after: 300, event: plan(() => "completed") },

  // Children settle, then the lead yields its turn with a diff to review.
  { after: 500, event: { data: { ...apiTask, filesChanged: 2, status: "done" }, event: "task.updated" } },
  { after: 300, event: { data: { ...testTask, filesChanged: 1, status: "done" }, event: "task.updated" } },
  {
    after: 500,
    event: say(LEAD_TASK_ID, {
      kind: "agent_text",
      text: "Done. `120 req/min` per tenant by default, `429` with `Retry-After` when the bucket is empty. The settings page passed review on round two. Five files changed — the diff is on the right.",
    }),
  },
  {
    after: 300,
    event: {
      data: { ...leadTask, filesChanged: diff.files.length, status: "waiting" },
      event: "task.updated",
    },
  },
  { after: 200, event: say(LEAD_TASK_ID, { kind: "turn_ended", stop_reason: "end_turn" }) },
];

/** How long one pass of the script takes, end to end. */
export const scriptDuration = script.reduce((total, beat) => total + beat.after, 0);
