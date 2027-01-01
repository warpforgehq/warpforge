/**
 * The task opens a pull request, a check fails and a reviewer comments on a
 * line. The visitor sees the comment on the diff, hands it to the agent,
 * watches the fix turn the pull request green, then finds it in the inbox.
 */
import { DEFAULT_INBOX_FILTERS } from "@app/lib/inboxFilters";
import type { DaemonEvent, TaskInfo, TaskPullRequest } from "@app/protocol";

import { say, tool } from "../beats";
import type { Beat } from "../types";
import {
  failingCheck,
  FIX_HEAD,
  MIGRATION,
  PR_TASK_ID,
  prTask,
  REPO,
  taskPull,
  type timeline,
} from "./fixtures";
import type { Phase } from "./phases";

const pull = (pr: TaskPullRequest): DaemonEvent => ({
  data: { pull_request: pr, task_id: PR_TASK_ID },
  event: "task.pullRequest",
});

const taskIs = (status: TaskInfo["status"]): DaemonEvent => ({
  data: { ...prTask, status },
  event: "task.updated",
});

const DIFF_TAB = '[aria-label="Pull request sections"] [role="tab"]:nth-of-type(2)';
const SEND = "[data-pr-feedback] button:last-of-type";

/**
 * @param world The pull requests as this pass of the scene made them.
 * @param enter Moves the pull request to its next phase.
 * @returns The scene's beats.
 */
export function pullsScript(
  world: ReturnType<typeof timeline>,
  enter: (phase: Phase) => void,
): Beat[] {
  return [
    { after: 0, event: pull(taskPull()) },
    { after: 50, ui: { activeSurface: "pull-request" } },

    { after: 2200, world: () => enter("reviewed") },
    {
      after: 0,
      event: pull(
        taskPull({
          checks: "failing",
          failedChecks: [failingCheck],
          openComments: [world.reviewComment],
        }),
      ),
    },
    { after: 2600, press: DIFF_TAB },

    { after: 4200, press: SEND },
    { after: 1000, event: taskIs("running") },
    { after: 500, event: tool(PR_TASK_ID, "x1", "gh run view --job 1 --log-failed", "execute", "in_progress") },
    { after: 900, event: tool(PR_TASK_ID, "x1", "gh run view --job 1 --log-failed", "execute", "completed") },
    {
      after: 300,
      event: say(PR_TASK_ID, {
        kind: "agent_text",
        text: "Same cause for both: the one-statement backfill holds the lock, and the migration test times out on it. I'll backfill tenant by tenant.",
      }),
    },
    { after: 500, event: tool(PR_TASK_ID, "x2", `Edit ${MIGRATION}`, "edit", "in_progress") },
    { after: 1000, event: tool(PR_TASK_ID, "x2", `Edit ${MIGRATION}`, "edit", "completed") },
    { after: 300, event: tool(PR_TASK_ID, "x3", "bun test", "execute", "in_progress") },
    { after: 900, event: tool(PR_TASK_ID, "x3", "bun test", "execute", "completed") },
    { after: 300, event: tool(PR_TASK_ID, "x4", "git push", "execute", "in_progress") },
    { after: 700, event: tool(PR_TASK_ID, "x4", "git push", "execute", "completed") },

    { after: 200, world: () => enter("fixed") },
    { after: 0, event: pull(taskPull({ checks: "passing", headOid: FIX_HEAD })) },
    {
      after: 300,
      event: say(PR_TASK_ID, {
        kind: "agent_text",
        text: "Pushed. The backfill now commits per tenant, checks are green, and I replied to Mara on the thread.",
      }),
    },
    { after: 100, event: say(PR_TASK_ID, { kind: "turn_ended", stop_reason: "end_turn" }) },
    { after: 0, event: taskIs("waiting") },

    {
      after: 3600,
      ui: {
        inboxFilters: { ...DEFAULT_INBOX_FILTERS, scope: "everyone" },
        inboxSelectedKey: `${REPO}#${world.summary.number}`,
        openTaskId: null,
        sidebarMode: "inbox",
        view: "inbox",
      },
    },
    { after: 4200, press: DIFF_TAB },
  ];
}
