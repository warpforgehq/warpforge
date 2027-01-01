/**
 * The pull request at the three moments the scene shows: just opened,
 * reviewed with a failing check, and fixed by the agent that opened it.
 */
import type { PullCheckRun, PullCommit, PullRequestDiff, PullThread } from "@app/protocol";

import { checks, diffAt, type timeline } from "./fixtures";

export type Phase = "opened" | "reviewed" | "fixed";
type World = ReturnType<typeof timeline>;

interface PullState {
  checks: PullCheckRun[];
  commits: PullCommit[];
  diff: PullRequestDiff;
  thread: PullThread;
}

const FIRST_CHECK = { fixed: "passing", opened: "pending", reviewed: "failing" } as const;

/**
 * @param world The pull requests as this pass of the scene made them.
 * @param phase How far the review has come.
 * @returns What the inbox reads about our pull request at that point.
 */
export function pullAt(world: World, phase: Phase): PullState {
  const fixed = phase === "fixed";
  return {
    checks: checks.map((run, index) => (index === 0 ? { ...run, state: FIRST_CHECK[phase] } : run)),
    commits: fixed ? [...world.commits, world.fixCommit] : world.commits,
    diff: diffAt(fixed),
    thread: {
      ...world.thread,
      comments:
        phase === "opened"
          ? []
          : world.thread.comments.map((comment) =>
              fixed && comment.kind === "review_comment"
                ? { ...comment, replies: [world.fixReply], resolved: true }
                : comment,
            ),
    },
  };
}
