/**
 * The world the landing-page demo runs in.
 *
 * These are the daemon's own wire types, fed to `daemon.enableDemoMode` — the
 * same seam the app's tests use. Nothing here is a lookalike: the components
 * on the page are the app's, and this is the state they read.
 *
 * The scenario is one orchestrator task ("Add per-tenant rate limiting") that
 * farms out two sub-agents and a review-loop workflow over MCP, so the demo can
 * show the task tree, the agent switcher and a multi-file diff as the app draws them.
 */
import { daemon } from "@app/daemon";
import type { FileDoc, Snapshot, TaskDiff } from "@app/protocol";

import { agents, project, services, task } from "../world";
import { docFromDiff } from "../docs";
import { PAGE_PATH, WORKFLOW_ID } from "./workflow";

export const LEAD_TASK_ID = "tsk_rate_limit";
const API_TASK_ID = "tsk_rate_limit_api";
const TEST_TASK_ID = "tsk_rate_limit_tests";

/** The orchestrator. Starts queued; the script walks it to `done`. */
export const leadTask = task({
  id: LEAD_TASK_ID,
  prompt: "Add per-tenant rate limiting to the public API, with tests, docs and a settings page.",
  title: "Add per-tenant rate limiting",
});

/** Sub-agents, spawned mid-run. They are ordinary tasks with a parent id. */
export const apiTask = task({
  id: API_TASK_ID,
  parentTaskId: LEAD_TASK_ID,
  prompt: "Implement the token-bucket middleware and wire it into the router.",
  status: "running",
  title: "Token-bucket middleware",
});

export const testTask = task({
  agent: "codex",
  id: TEST_TASK_ID,
  parentTaskId: LEAD_TASK_ID,
  prompt: "Cover the limiter: burst, refill, and the per-tenant key.",
  status: "running",
  title: "Limiter test suite",
});

export const snapshot: Snapshot = {
  agents,
  portforwards: [],
  projects: [project],
  services,
  sessionHistory: {},
  tasks: [leadTask],
  terminals: [],
};

const RATE_LIMIT_TS = `import type { NextFunction, Request, Response } from "express";

import { TokenBucket } from "./token-bucket";
import { limitOf, tenantOf } from "../tenancy";

const buckets = new Map<string, TokenBucket>();

/** Per-tenant token bucket, sized by the limit saved in settings. */
export function rateLimit(windowMs = 60_000) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = tenantOf(req);
    const limit = limitOf(key);
    let bucket = buckets.get(key);
    if (bucket?.limit !== limit) {
      bucket = new TokenBucket(limit, windowMs);
      buckets.set(key, bucket);
    }
    if (!bucket.take()) {
      res.setHeader("Retry-After", bucket.retryAfterSeconds());
      return res.status(429).json({ error: "rate_limited" });
    }
    next();
  };
}
`;

const RATE_LIMITS_TSX = `import { useLimit } from "../api/limits";

export function RateLimits() {
  const { limit, save } = useLimit();
  return (
    <form action={save}>
      <label>
        Requests per minute
        <input name="limit" type="number" min={1} defaultValue={limit} />
      </label>
      <button>Save</button>
    </form>
  );
}
`;

export const diff: TaskDiff = {
  branch: "feat/per-tenant-rate-limit",
  files: [
    {
      hunks: [
        {
          lines: RATE_LIMIT_TS.trimEnd()
            .split("\n")
            .map((line) => `+${line}`),
          newLines: RATE_LIMIT_TS.trimEnd().split("\n").length,
          newStart: 1,
          oldLines: 0,
          oldStart: 0,
          resolution: null,
        },
      ],
      oldPath: null,
      path: "api/src/middleware/rate-limit.ts",
      status: "added",
    },
    {
      hunks: [
        {
          lines: [
            ' import { json } from "express";',
            '+import { rateLimit } from "./middleware/rate-limit";',
            " ",
            " export const router = Router();",
            "+router.use(rateLimit());",
            " router.use(json());",
          ],
          newLines: 6,
          newStart: 8,
          oldLines: 4,
          oldStart: 8,
          resolution: null,
        },
      ],
      oldPath: null,
      path: "api/src/router.ts",
      status: "modified",
    },
    {
      hunks: [
        {
          lines: [
            '+test("refills after the window", async () => {',
            "+  const bucket = new TokenBucket(2, 50);",
            "+  expect(bucket.take()).toBe(true);",
            "+  expect(bucket.take()).toBe(true);",
            "+  expect(bucket.take()).toBe(false);",
            "+  await sleep(60);",
            "+  expect(bucket.take()).toBe(true);",
            "+});",
          ],
          newLines: 8,
          newStart: 1,
          oldLines: 0,
          oldStart: 0,
          resolution: null,
        },
      ],
      oldPath: null,
      path: "api/test/rate-limit.test.ts",
      status: "added",
    },
    {
      hunks: [
        {
          lines: [
            " ## Limits",
            " ",
            "-The public API is unmetered.",
            "+Each tenant gets 120 requests per minute. Exceeding it returns",
            "+`429` with a `Retry-After` header.",
          ],
          newLines: 4,
          newStart: 9,
          oldLines: 3,
          oldStart: 9,
          resolution: null,
        },
      ],
      oldPath: null,
      path: "docs/api/limits.md",
      status: "modified",
    },
    {
      hunks: [
        {
          lines: RATE_LIMITS_TSX.trimEnd()
            .split("\n")
            .map((line) => `+${line}`),
          newLines: RATE_LIMITS_TSX.trimEnd().split("\n").length,
          newStart: 1,
          oldLines: 0,
          oldStart: 0,
          resolution: null,
        },
      ],
      oldPath: null,
      path: PAGE_PATH,
      status: "added",
    },
  ],
  ignored: [],
  ignoredAvailable: true,
  ignoredTruncated: false,
  taskId: LEAD_TASK_ID,
  untrackedAvailable: true,
  untrackedPaths: ["api/src/middleware/rate-limit.ts", "api/test/rate-limit.test.ts", PAGE_PATH],
};

/** Until the workflow's fix stage edits it, the page lacks the check its reviewer asks for. */
function currentDiff(): TaskDiff {
  const edits = (daemon.getState().sessionUpdates[WORKFLOW_ID] ?? []).filter(
    (update) => update.kind === "file_edit",
  );
  if (edits.length > 1) return diff;
  return {
    ...diff,
    files: diff.files.map((file) =>
      file.path === PAGE_PATH
        ? {
            ...file,
            hunks: file.hunks.map((hunk) => ({
              ...hunk,
              lines: hunk.lines.map((line) => line.replace(" min={1}", "")),
            })),
          }
        : file,
    ),
  };
}

export const fileDocFor = (path: string): FileDoc => docFromDiff(currentDiff(), path);

/**
 * The diff as it stands *right now* — only the files the transcript has
 * already reported editing.
 *
 * The app invalidates the diff query on every `file_edit` it sees, so reading
 * the session history back here makes the diff and the changes rail fill up in
 * step with the conversation, with no extra events to keep in sync. It also
 * empties itself on replay, because seeding the demo clears that history.
 */
export function diffFor(taskId: string = LEAD_TASK_ID): TaskDiff {
  const own = taskId === WORKFLOW_ID ? WORKFLOW_ID : LEAD_TASK_ID;
  const edited = new Set(
    (daemon.getState().sessionUpdates[own] ?? [])
      .filter((update) => update.kind === "file_edit")
      .map((update) => update.path),
  );
  return { ...diff, files: currentDiff().files.filter((file) => edited.has(file.path)), taskId };
}
