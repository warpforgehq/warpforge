/**
 * Factory's browser check: a tester opens the invoices page twice, before and
 * after the fix. Records, wording and order follow the daemon's verify stage.
 */
import type { TaskInfo, WorkflowVerification } from "@app/protocol";

import { card, say, tool } from "../beats";
import type { Beat } from "../types";

export const VERIFY_ID = "tsk_invoice_csv_verify_1";
export const RECHECK_ID = "tsk_invoice_csv_verify_2";

export const VERIFY_FINDING =
  "1. [high] `api/src/routes/invoices.ts:11` — with the dates reversed, Export CSV downloads all 1,204 invoices; the page itself shows \"Start date is after end date\" (verify (claude))";

const shot = (name: string) => ({
  mimeType: "image/png",
  name,
  path: `/Users/dev/.warpforge/evidence/tsk_invoice_csv/${name}`,
});

const SHOTS = [shot("shot-1.png"), shot("shot-2.png"), shot("shot-3.png")];

const running = (taskId: string, attempt: number): WorkflowVerification => ({
  attempt,
  checklist: [],
  evidence: [],
  summary: "",
  taskId,
  verdict: null,
});

const FAILED: WorkflowVerification = {
  ...running(VERIFY_ID, 1),
  checklist: [
    { evidence: ["shot-1.png"], status: "pass", step: "Export January as CSV" },
    {
      evidence: ["shot-2.png"],
      note: "downloaded all 1,204 invoices",
      status: "fail",
      step: "Export with the dates reversed",
    },
    { status: "pass", step: "No console errors" },
  ],
  evidence: SHOTS.slice(0, 2),
  summary: "The export works, but it ignores a reversed date range.",
  verdict: "fail",
};

const PASSED: WorkflowVerification = {
  ...running(RECHECK_ID, 2),
  checklist: [
    {
      evidence: ["shot-3.png"],
      note: "rejected, nothing downloads",
      status: "pass",
      step: "Export with the dates reversed",
    },
    { status: "pass", step: "Export January as CSV" },
    { status: "pass", step: "No console errors" },
  ],
  evidence: SHOTS.slice(2),
  summary: "A reversed range is rejected and January still exports.",
  verdict: "pass",
};

/** The verifications on the parent at each point of the run, oldest first. */
export const VERIFICATIONS = {
  failed: [FAILED],
  opened: [running(VERIFY_ID, 1)],
  passed: [FAILED, PASSED],
  rechecking: [FAILED, running(RECHECK_ID, 2)],
  tested: [{ ...running(VERIFY_ID, 1), evidence: SHOTS.slice(0, 2) }],
} satisfies Record<string, WorkflowVerification[]>;

const PAGE = "http://localhost:4201/invoices";

interface Check {
  parentId: string;
  child: TaskInfo;
  /** The tester's browser steps, as tool titles. */
  steps: string[];
  /** Beats to play once the browser steps are done. */
  seen?: Beat[];
  verdict: string;
  detail: string;
  passed: boolean;
}

/**
 * One verify stage, from the tester starting to its verdict on the parent.
 * @param check What the tester does and finds.
 * @returns The stage's beats, without the parent's own state changes.
 */
function verifyStage({ parentId, child, steps, seen = [], verdict, detail, passed }: Check): Beat[] {
  const attempt = child.id === VERIFY_ID ? 1 : 2;
  const agents = [{ agent: child.agent, label: `verify ${attempt}/2`, taskId: child.id }];
  return [
    { after: 100, event: { data: child, event: "task.created" } },
    {
      after: 100,
      event: card(parentId, "stage_started", `Verify started (attempt ${attempt}/2)`, "running", {
        agents,
        stage: "verify",
      }),
    },
    {
      after: 200,
      event: say(child.id, {
        kind: "user_message",
        text: `You are the QA verification stage of a workflow pipeline (attempt ${attempt}/2). Check in the running application that the change does what the task asks. Do NOT edit source files.`,
      }),
    },
    ...steps.flatMap((title, index): Beat[] => [
      { after: index === 0 ? 600 : 150, event: tool(child.id, `v${index}`, title, "other", "in_progress") },
      { after: 350, event: tool(child.id, `v${index}`, title, "other", "completed") },
    ]),
    ...seen,
    { after: 500, event: say(child.id, { kind: "agent_text", text: verdict }) },
    { after: 200, event: say(child.id, { kind: "turn_ended", stop_reason: "end_turn" }) },
    { after: 100, event: { data: { ...child, status: "done" }, event: "task.updated" } },
    {
      after: 100,
      event: card(
        parentId,
        "review_result",
        passed ? "Verification passed" : "Verification failed",
        passed ? "success" : "warning",
        { agents, detail, stage: "verify" },
      ),
    },
  ];
}

export const firstCheck = (parentId: string, child: TaskInfo, seen: Beat[]): Beat[] =>
  verifyStage({
    child,
    detail: `**Verification: FAIL** (attempt 1)\n\n${FAILED.summary}\n\n${VERIFY_FINDING}`,
    parentId,
    passed: false,
    seen,
    steps: [
      `browser_navigate ${PAGE}`,
      "browser_click Export CSV",
      "browser_screenshot shot-1.png",
      "browser_type From: 2026-01-31, To: 2026-01-01",
      "browser_click Export CSV",
      "browser_screenshot shot-2.png",
    ],
    verdict:
      "**Fail.** January exports correctly. With the dates reversed the page shows an error, but Export CSV still downloads all 1,204 invoices.",
  });

export const secondCheck = (parentId: string, child: TaskInfo): Beat[] =>
  verifyStage({
    child,
    detail: `**Verification: PASS** (attempt 2)\n\n${PASSED.summary}`,
    parentId,
    passed: true,
    steps: [
      `browser_navigate ${PAGE}?from=2026-01-31&to=2026-01-01`,
      "browser_click Export CSV",
      "browser_screenshot shot-3.png",
      "browser_console",
    ],
    verdict: "**Pass.** The reversed range is rejected and nothing downloads. January still exports.",
  });
