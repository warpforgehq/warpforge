/**
 * A Factory run, beat by beat, in the order the daemon emits it: the parent's
 * `task.updated` carries each stage change, the stage tasks report through
 * their own sessions, and the parent's conversation gets the workflow cards.
 */
import type { DaemonEvent } from "@app/protocol";

import { card, say, tool } from "../beats";
import type { Beat } from "../types";
import {
  FACTORY_TASK_ID,
  FIX_ID,
  fixTask,
  IMPLEMENT_ID,
  implementTask,
  parentAt,
  pullRequest,
  recheckTask,
  REVIEW_ID,
  reviewTask,
  runnerAt,
  verifyTask,
} from "./fixtures";
import { firstCheck, secondCheck, VERIFICATIONS, VERIFY_FINDING } from "./verify";

const parent = (...args: Parameters<typeof parentAt>): DaemonEvent => ({
  data: parentAt(...args),
  event: "task.updated",
});

const runner = (...args: Parameters<typeof runnerAt>): DaemonEvent => ({
  data: runnerAt(...args),
  event: "runner.updated",
});

const IMPLEMENTER = { agent: "claude", label: "implement", taskId: IMPLEMENT_ID };
const REVIEWER = { agent: "codex", label: "reviewer (codex)", taskId: REVIEW_ID };
const FIXER = { agent: "claude", label: "fix (verify 1/2)", taskId: FIX_ID };

export const script: Beat[] = [
  // A replay starts queued, with no Pipeline tab to stay on.
  { after: 0, ui: { activeSurface: "diff" } },

  // Picked up from the queue.
  { after: 1400, event: runner({ resolvedLocation: "checkout", state: "running" }) },
  { after: 100, event: parent({ stage: "implement" }, 0) },
  {
    after: 200,
    event: card(FACTORY_TASK_ID, "workflow_started", "Workflow started: Implement + verify + review loop", "info", {
      detail: "**Stages:** implement → verify → review → fix  \n**Review limit:** 3 round(s)",
    }),
  },
  { after: 300, event: { data: implementTask, event: "task.created" } },
  {
    after: 100,
    event: card(FACTORY_TASK_ID, "stage_started", "Implement started", "running", {
      agents: [IMPLEMENTER],
      stage: "implement",
    }),
  },
  {
    after: 300,
    event: say(IMPLEMENT_ID, {
      kind: "user_message",
      text: "You are the implementation stage of a workflow pipeline. Implement the task completely: write the code, keep the change focused, and verify your work with builds/tests where feasible.\n\n## Task\n#128 Export invoices as CSV",
    }),
  },
  { after: 700, event: tool(IMPLEMENT_ID, "i1", "Read api/src/routes/invoices.ts", "read", "in_progress") },
  { after: 500, event: tool(IMPLEMENT_ID, "i1", "Read api/src/routes/invoices.ts", "read", "completed") },
  { after: 400, event: tool(IMPLEMENT_ID, "i2", "Write api/src/export/csv.ts", "edit", "in_progress") },
  { after: 900, event: tool(IMPLEMENT_ID, "i2", "Write api/src/export/csv.ts", "edit", "completed") },
  {
    after: 100,
    event: say(IMPLEMENT_ID, {
      additions: 20,
      deletions: 0,
      kind: "file_edit",
      path: "api/src/export/csv.ts",
      tool_call_id: "i2",
    }),
  },
  {
    after: 500,
    event: say(IMPLEMENT_ID, {
      additions: 4,
      deletions: 0,
      kind: "file_edit",
      path: "api/src/routes/invoices.ts",
      tool_call_id: "i3",
    }),
  },
  {
    after: 500,
    event: say(IMPLEMENT_ID, {
      additions: 4,
      deletions: 0,
      kind: "file_edit",
      path: "api/test/export-csv.test.ts",
      tool_call_id: "i4",
    }),
  },
  {
    after: 400,
    event: say(IMPLEMENT_ID, {
      additions: 3,
      deletions: 0,
      kind: "file_edit",
      path: "web/src/pages/Invoices.tsx",
      tool_call_id: "i6",
    }),
  },
  { after: 300, event: tool(IMPLEMENT_ID, "i5", "bun test api/test", "execute", "in_progress") },
  { after: 1200, event: tool(IMPLEMENT_ID, "i5", "bun test api/test", "execute", "completed") },
  {
    after: 300,
    event: say(IMPLEMENT_ID, {
      kind: "agent_text",
      text: "The invoices page has an Export CSV button, backed by `GET /invoices?format=csv`. Quoting is covered by a test; the suite passes.",
    }),
  },
  { after: 200, event: say(IMPLEMENT_ID, { kind: "turn_ended", stop_reason: "end_turn" }) },
  { after: 100, event: { data: { ...implementTask, status: "done" }, event: "task.updated" } },
  {
    after: 100,
    event: card(FACTORY_TASK_ID, "agent_output", "Implement completed", "success", {
      agents: [IMPLEMENTER],
      detail: "The invoices page exports an RFC 4180 CSV. Tests pass.",
      stage: "implement",
    }),
  },

  // Tested in the running app: the export ignores a reversed date range.
  { after: 600, event: parent({ stage: "verify", verifications: VERIFICATIONS.opened }, 1) },
  ...firstCheck(FACTORY_TASK_ID, verifyTask, [
    { after: 100, event: parent({ stage: "verify", verifications: VERIFICATIONS.tested }, 1) },
  ]),
  { after: 0, event: parent({ stage: "verify", verifications: VERIFICATIONS.failed }, 2) },
  {
    after: 100,
    event: card(
      FACTORY_TASK_ID,
      "status",
      "Verification attempt 1/2 did not pass — sending its findings to a fix.",
      "info",
    ),
  },

  // Fixed.
  { after: 3200, event: parent({ stage: "fix", verifications: VERIFICATIONS.failed }, 2) },
  { after: 100, event: { data: fixTask, event: "task.created" } },
  {
    after: 100,
    event: card(FACTORY_TASK_ID, "stage_started", "Fix started", "running", { agents: [FIXER], stage: "fix" }),
  },
  {
    after: 300,
    event: say(FIX_ID, {
      kind: "user_message",
      text: `You are the repair stage of a workflow pipeline. The QA verification stage exercised the change in the running app and found the problems listed below.\n\n${VERIFY_FINDING}`,
    }),
  },
  { after: 500, event: tool(FIX_ID, "f1", "Edit api/src/routes/invoices.ts", "edit", "in_progress") },
  { after: 800, event: tool(FIX_ID, "f1", "Edit api/src/routes/invoices.ts", "edit", "completed") },
  {
    after: 100,
    event: say(FIX_ID, {
      additions: 1,
      deletions: 1,
      kind: "file_edit",
      path: "api/src/routes/invoices.ts",
      tool_call_id: "f1",
    }),
  },
  {
    after: 300,
    event: say(FIX_ID, {
      kind: "agent_text",
      text: "Both formats now go through the same validated range; a reversed one is a `400` for CSV too.",
    }),
  },
  { after: 200, event: say(FIX_ID, { kind: "turn_ended", stop_reason: "end_turn" }) },
  { after: 100, event: { data: { ...fixTask, status: "done" }, event: "task.updated" } },
  {
    after: 100,
    event: card(FACTORY_TASK_ID, "agent_output", "Fix completed", "success", { agents: [FIXER], stage: "fix" }),
  },

  // Tested again.
  { after: 1300, event: parent({ stage: "verify", verifications: VERIFICATIONS.rechecking }, 3) },
  ...secondCheck(FACTORY_TASK_ID, recheckTask),
  { after: 0, event: parent({ stage: "verify", verifications: VERIFICATIONS.passed }, 4) },

  // Reviewed once it works.
  {
    after: 2600,
    event: parent({ round: 1, stage: "review", verifications: VERIFICATIONS.passed }, 4),
  },
  { after: 100, event: { data: reviewTask, event: "task.created" } },
  {
    after: 100,
    event: card(FACTORY_TASK_ID, "stage_started", "Review round 1/3 started", "running", {
      agents: [REVIEWER],
      detail: "1 reviewer(s) running.",
      stage: "review",
    }),
  },
  {
    after: 300,
    event: say(REVIEW_ID, {
      kind: "user_message",
      text: "You are a code reviewer in a workflow pipeline (round 1/3). Review the implementation against the task. Do not edit files.",
    }),
  },
  { after: 500, event: tool(REVIEW_ID, "r1", "Read api/src/routes/invoices.ts", "read", "in_progress") },
  { after: 700, event: tool(REVIEW_ID, "r1", "Read api/src/routes/invoices.ts", "read", "completed") },
  {
    after: 500,
    event: say(REVIEW_ID, {
      kind: "agent_text",
      text: "**Approved.** The range is validated before either format is produced.",
    }),
  },
  { after: 200, event: say(REVIEW_ID, { kind: "turn_ended", stop_reason: "end_turn" }) },
  { after: 100, event: { data: { ...reviewTask, status: "done" }, event: "task.updated" } },
  {
    after: 100,
    event: card(FACTORY_TASK_ID, "review_result", "reviewer (codex): approved", "success", {
      agents: [REVIEWER],
      stage: "review",
    }),
  },

  // Finished: the parent yields, Factory opens the draft PR.
  {
    after: 300,
    event: parent(
      { round: 1, stage: "done", verdict: "approve", verifications: VERIFICATIONS.passed },
      5,
      { filesChanged: 4, status: "waiting" },
    ),
  },
  {
    after: 100,
    event: card(
      FACTORY_TASK_ID,
      "workflow_finished",
      "Workflow Implement + verify + review loop finished after 1 review round(s).",
      "success",
    ),
  },
  { after: 200, event: runner({ resolvedLocation: "checkout", state: "delivering" }) },
  {
    after: 2400,
    event: { data: { pull_request: pullRequest, task_id: FACTORY_TASK_ID }, event: "task.pullRequest" },
  },
  {
    after: 100,
    event: runner({
      prNumber: pullRequest.number,
      prUrl: pullRequest.url,
      resolvedLocation: "checkout",
      state: "delivered",
    }),
  },
];
