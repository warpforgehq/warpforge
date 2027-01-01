import { daemon } from "@app/daemon";

import { say } from "../beats";
import { diffAt, fixDiff, PR_TASK_ID, type timeline } from "./fixtures";
import { type Phase, pullAt } from "./phases";

type World = ReturnType<typeof timeline>;

/** How the feedback notice's prompt opens. The script plays the agent's reply to it. */
const FEEDBACK_PROMPT = "New feedback on your pull request #";

/**
 * Answer the inbox's `tracker.pulls.*` reads from the scene's world, and take
 * the prompt the feedback notice sends.
 * @param world The pull requests as this pass of the scene made them.
 * @param phase How far the review has come.
 * @param method The RPC.
 * @param params Its params; reads carry the PR `number`.
 * @returns The reply, or `undefined` for a method this does not serve.
 */
export function servePulls(
  world: World,
  phase: Phase,
  method: string,
  params: unknown,
): Promise<unknown> | undefined {
  const number = Number((params as { number?: unknown } | undefined)?.number);
  const ours = number === world.summary.number;
  const other = world.pulls.find((pr) => pr.number === number) ?? world.summary;
  const state = pullAt(world, phase);
  const { additions, deletions } = state.diff;
  const range = (params ?? {}) as { from_oid?: string; to_oid?: string };
  const [first] = world.commits;
  const ranged =
    range.from_oid === first.oid ? fixDiff : range.to_oid === first.oid ? diffAt(false) : state.diff;
  switch (method) {
    case "tracker.pulls.list":
      return Promise.resolve({ items: world.pulls.map((pr) =>
          pr.number === world.summary.number ? { ...pr, additions, deletions } : pr,
        ),
      });
    case "tracker.pulls.details":
      return Promise.resolve(
        ours
          ? { ...world.details, additions, deletions }
          : { ...world.details, ...other, additions: 0, body: "", changedFiles: 0, deletions: 0 },
      );
    case "tracker.pulls.diff":
      return Promise.resolve(
        ours ? ranged : { additions: 0, deletions: 0, files: [], patch: "", truncated: false },
      );
    case "tracker.pulls.commits":
      return Promise.resolve({ items: ours ? state.commits : [] });
    case "tracker.pulls.thread":
      return Promise.resolve(
        ours
          ? state.thread
          : { ...state.thread, comments: [], headRefName: other.headRefName },
      );
    case "tracker.pulls.checks":
      return Promise.resolve({ items: ours ? state.checks : [] });
    case "session.prompt": {
      const { task_id, text } = params as { task_id: string; text: string };
      if (task_id !== PR_TASK_ID || !text.startsWith(FEEDBACK_PROMPT)) return undefined;
      daemon.demoEvent(say(PR_TASK_ID, { kind: "user_message", text }));
      return Promise.resolve({});
    }
    default:
      return undefined;
  }
}
