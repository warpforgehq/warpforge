/**
 * A backlog item run through Factory: a parent task and its stage tasks. It
 * runs in the project folder rather than a worktree: the browser check needs
 * the running dev services (ADR 0024).
 */
import { daemon } from "@app/daemon";
import type {
  CheckoutLease,
  FileDoc,
  RunnerEntry,
  RunnerStatus,
  Snapshot,
  TaskDiff,
  TaskPullRequest,
} from "@app/protocol";

import { docFromDiff } from "../docs";
import { added, type PatchFile, taskDiff } from "../patch";
import { RECHECK_ID, VERIFY_ID } from "./verify";
import { node, stageTask, workflowAt } from "../workflow";
import { agents, PROJECT, project, services, T0, task } from "../world";

export const FACTORY_TASK_ID = "tsk_invoice_csv";
export const IMPLEMENT_ID = "tsk_invoice_csv_implement";
export const REVIEW_ID = "tsk_invoice_csv_review";
export const FIX_ID = "tsk_invoice_csv_fix";

const TITLE = "Export invoices as CSV";
const BRANCH = `warpforge/task/${FACTORY_TASK_ID}`;
const T0_SECS = Math.floor(T0 / 1000);

/** As the backlog item was queued. */
export const queuedTask = task({
  id: FACTORY_TASK_ID,
  prompt:
    "#128 Export invoices as CSV\n\nFinance wants a CSV download of a tenant's invoices for a date range, from the invoices page.",
  tags: ["runner", "workflow:verify-review-loop"],
  title: TITLE,
  worktree: null,
});

export const implementTask = stageTask(queuedTask, IMPLEMENT_ID, "implement", "claude");
export const verifyTask = stageTask(queuedTask, VERIFY_ID, "verify", "claude");
export const recheckTask = stageTask(queuedTask, RECHECK_ID, "verify", "claude");
export const reviewTask = stageTask(queuedTask, REVIEW_ID, "review", "codex");
export const fixTask = stageTask(queuedTask, FIX_ID, "fix", "claude");

/** The parent at each point of the run. */
export const parentAt = workflowAt({
  id: "verify-review-loop",
  name: "Implement + verify + review loop",
  nodes: [
    node("implement", "implement", implementTask),
    node("verify 1/2", "verify", verifyTask),
    node("fix (verify 1/2)", "fix", fixTask),
    node("verify 2/2", "verify", recheckTask),
    node("reviewer (codex), round 1/3", "review", reviewTask),
  ],
  parent: queuedTask,
});

/** Factory's hold on the project folder while the task runs in it. */
const LEASE: CheckoutLease = {
  branch: BRANCH,
  itemNumber: 128,
  project: PROJECT,
  returnBranch: "main",
  state: "running",
  taskId: FACTORY_TASK_ID,
  updatedAt: T0_SECS,
};

const entryAt = (over: Partial<RunnerEntry>): RunnerEntry => ({
  deliver: true,
  enqueuedAt: T0_SECS,
  itemId: "itm_128",
  number: 128,
  position: 0,
  priority: "high",
  project: PROJECT,
  runLocation: "default",
  state: "queued",
  taskId: FACTORY_TASK_ID,
  title: TITLE,
  updatedAt: T0_SECS,
  workflow: "verify-review-loop",
  ...over,
});

/**
 * The project's Factory status with its one entry in `state`.
 * @param over Fields of the entry that changed.
 * @returns What `runner.status` answers and `runner.updated` carries.
 */
export function runnerAt(over: Partial<RunnerEntry>): RunnerStatus {
  const busy = over.state === "running" || over.state === "delivering";
  return {
    checkout: busy ? LEASE : null,
    dispatchedToday: over.state === "queued" ? 0 : 1,
    entries: [entryAt(over)],
    hold: null,
    settings: {
      agent: "claude",
      headroomPct: 80,
      maxConcurrent: 2,
      maxOpenPrs: 3,
      maxPerDay: 10,
      minFreeGb: 25,
      model: null,
      project: PROJECT,
      runLocation: "auto",
      updatedAt: T0_SECS,
      workflow: "verify-review-loop",
    },
  };
}

export const pullRequest: TaskPullRequest = {
  author: "warpforge-bot",
  checks: "pending",
  failedChecks: [],
  headOid: "4f2c9a1e",
  number: 41,
  openComments: [],
  state: "draft",
  title: TITLE,
  url: "https://github.com/atlas-dev/atlas/pull/41",
};

export const snapshot: Snapshot = {
  agents,
  portforwards: [],
  projects: [project],
  services,
  sessionHistory: {},
  tasks: [queuedTask],
  terminals: [],
};

const CSV_TS = `import type { Invoice } from "../billing/types";

const HEADER = ["number", "issued_at", "customer", "currency", "total"];

/** RFC 4180: quote a field that holds a comma, a quote or a newline. */
function field(value: string): string {
  return /[",\\n]/.test(value) ? \`"\${value.replaceAll('"', '""')}"\` : value;
}

export function invoicesToCsv(invoices: Invoice[]): string {
  const rows = invoices.map((invoice) => [
    invoice.number,
    invoice.issuedAt.toISOString(),
    invoice.customerName,
    invoice.currency,
    (invoice.totalCents / 100).toFixed(2),
  ]);
  return [HEADER, ...rows].map((row) => row.map(field).join(",")).join("\\r\\n");
}
`;

const TEST_TS = `test("quotes a customer name with a comma", () => {
  const csv = invoicesToCsv([invoice({ customerName: "Acme, Inc." })]);
  expect(csv.split("\\r\\n")[1]).toContain('"Acme, Inc."');
});
`;

const FILES: PatchFile[] = [
  added("api/src/export/csv.ts", CSV_TS),
  {
    lines: [
      ' import { Router } from "express";',
      ' import { listInvoices } from "../billing/invoices";',
      '+import { invoicesToCsv } from "../export/csv";',
      ' import { range, tenantOf } from "../tenancy";',
      " ",
      " export const invoices = Router();",
      " ",
      ' invoices.get("/", async (req, res) => {',
      "+  if (req.query.format === \"csv\") {",
      '+    res.type("text/csv").attachment("invoices.csv");',
      "+    return res.send(invoicesToCsv(await listInvoices(tenantOf(req), range(req))));",
      "+  }",
      "   res.json(await listInvoices(tenantOf(req), range(req)));",
    ],
    oldStart: 1,
    path: "api/src/routes/invoices.ts",
  },
  added("api/test/export-csv.test.ts", TEST_TS),
  {
    lines: [
      "       <h1>Invoices</h1>",
      "       <DateRange value={range} onChange={setRange} />",
      "+      <a href={`/api/invoices?format=csv&from=${range.from}&to=${range.to}`} download>",
      "+        Export CSV",
      "+      </a>",
      "       <InvoiceTable range={range} />",
      "     </main>",
    ],
    oldStart: 8,
    path: "web/src/pages/Invoices.tsx",
  },
];

export const diff = taskDiff(FILES, FACTORY_TASK_ID, BRANCH);

/** Until the fix stage edits the route, its CSV branch skips the range check. */
function currentDiff(): TaskDiff {
  const fixed = (daemon.getState().sessionUpdates[FIX_ID] ?? []).some(
    (update) => update.kind === "file_edit",
  );
  if (fixed) return diff;
  const unchecked = (line: string) =>
    line.includes("invoicesToCsv(await") ? line.replace("range(req)", "req.query") : line;
  return {
    ...diff,
    files: diff.files.map((file) => ({
      ...file,
      hunks: file.hunks.map((hunk) => ({ ...hunk, lines: hunk.lines.map(unchecked) })),
    })),
  };
}

export const fileDocFor = (path: string): FileDoc => docFromDiff(currentDiff(), path);

/** The run's diff: the files any stage has reported editing so far. */
export function diffFor(): TaskDiff {
  const updates = daemon.getState().sessionUpdates;
  const edited = new Set(
    [IMPLEMENT_ID, FIX_ID].flatMap((id) =>
      (updates[id] ?? []).flatMap((update) => (update.kind === "file_edit" ? [update.path] : [])),
    ),
  );
  return { ...diff, files: currentDiff().files.filter((file) => edited.has(file.path)) };
}
