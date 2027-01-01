import type { Scene } from "../types";
import { evidence } from "./evidence";
import { diffFor, FACTORY_TASK_ID, fileDocFor, runnerAt, snapshot } from "./fixtures";
import { script } from "./script";

/** A backlog item started in Factory, walked from the queue to a draft PR. */
export const factory: Scene = {
  expand: [FACTORY_TASK_ID],
  // Long enough to read the finished run before the replay takes it away.
  hold: 8000,
  id: "factory",
  openTaskId: FACTORY_TASK_ID,
  request: (method, params) => {
    // The status the queued item starts from; later states arrive as
    // `runner.updated`, which the app folds into this same query.
    if (method === "runner.status") return Promise.resolve(runnerAt({ state: "queued" }));
    if (method === "workflow.evidence") {
      return Promise.resolve(evidence(String((params as { name?: unknown })?.name)));
    }
    return undefined;
  },
  script: () => script,
  seed: () => ({ diffFor, fileDocFor, sessionUpdates: {}, snapshot }),
};
