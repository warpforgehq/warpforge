import { docFromDiff } from "../docs";
import type { Scene } from "../types";
import { PR_TASK_ID, sessionUpdates, snapshot, timeline, worktreeDiffAt } from "./fixtures";
import type { Phase } from "./phases";
import { servePulls } from "./rpc";
import { pullsScript } from "./script";

let world = timeline(Math.floor(Date.now() / 1000));
let phase: Phase = "opened";

const worktreeDiff = () => worktreeDiffAt(phase === "fixed");

/** A task's PR is reviewed, fixed by its agent, and read again in the inbox. */
export const pulls: Scene = {
  // Long enough to read the review before the replay takes it away.
  hold: 10_000,
  id: "pulls",
  openTaskId: PR_TASK_ID,
  request: (method, params) => servePulls(world, phase, method, params),
  script: () => pullsScript(world, (next) => (phase = next)),
  seed: () => {
    world = timeline(Math.floor(Date.now() / 1000));
    phase = "opened";
    return {
      diffFor: worktreeDiff,
      fileDocFor: (path) => docFromDiff(worktreeDiff(), path),
      sessionUpdates,
      snapshot,
    };
  },
};
