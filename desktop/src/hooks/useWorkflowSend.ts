import { useCallback } from "react";

import { isFactoryTask } from "@/lib/factory";

import { daemon } from "../daemon";
import type { PromptSubmission, TaskInfo } from "../protocol";

export interface WorkflowSend {
  /** True while a pipeline (or a queued Factory task) stands in for the task's session. */
  isWorkflow: boolean;
  /** True while the pipeline has no barrier open: the composer has no addressee. */
  disabled: boolean;
  /**
   * True once the run has ended: a message continues the task in its own
   * session, in the run's checkout, and the pipeline does not run again.
   */
  followUp: boolean;
  /** Why nothing can take a message right now, or null when something can. */
  undeliverable: string | null;
  /** `undefined` keeps the composer's own default placeholder. */
  placeholder: string | undefined;
  /**
   * Deliver a composed message. Returns true when it was delivered as
   * pipeline input, so callers must not also prompt the task's session;
   * false hands it to the caller's `session.prompt`. Throws when the
   * pipeline has nowhere to take it.
   */
  send: (submission: PromptSubmission) => Promise<boolean>;
}

/**
 * Routing for messages typed into a workflow task's composer.
 *
 * While the pipeline runs, the daemon drives its stages and the task has no
 * session of its own: a message is only meaningful at the barriers where the
 * pipeline waits for a human, and each barrier has its own RPC. Once the run
 * has ended the task takes messages like any other; the daemon starts its
 * follow-up session with the run's report. Shared by every composer that can
 * be pointed at a task, so no surface falls through to the wrong path.
 * @param task The task a composer or notice is pointed at.
 * @returns The routing for that task.
 */
export function useWorkflowSend(task: TaskInfo): WorkflowSend {
  const run = task.workflowRun ?? null;
  // A Factory task waiting for its turn has no pipeline yet, and no session:
  // a prompt must not start one.
  const notStarted = !run && isFactoryTask(task);
  const waiting = run?.waiting ?? null;
  const finished = run?.stage === "done" || run?.stage === "failed";
  const live = !!run && !finished;
  const disabled = (live && !waiting) || notStarted;
  const undeliverable = notStarted
    ? "This Factory task has not started yet"
    : live && !waiting
      ? "The pipeline is running on its own; open a stage to message its agent"
      : null;

  const send = useCallback(
    async (submission: PromptSubmission): Promise<boolean> => {
      if (notStarted) throw new Error(undeliverable ?? "This Factory task has not started yet");
      if (!live) return false;
      const text = submission.text.trim();
      switch (waiting?.kind) {
        case "question":
          await daemon.workflowReply(task.id, text, waiting.barrierId ?? undefined);
          return true;
        case "paused":
          await daemon.workflowResume(task.id, text || undefined);
          return true;
        case "limit":
          // Typed guidance rides along with one more round of fixes.
          await daemon.workflowDecide(task.id, "extend", {
            barrierId: waiting.barrierId ?? undefined,
            note: text || undefined,
            rounds: 1,
          });
          return true;
        default:
          throw new Error(undeliverable ?? "Nothing can take this message");
      }
    },
    [live, notStarted, task.id, undeliverable, waiting],
  );

  return {
    disabled,
    followUp: finished,
    isWorkflow: live || notStarted,
    placeholder: notStarted
      ? "This Factory task starts on its own when it can — nothing to send yet."
      : waiting?.kind === "limit" && waiting.stage === "verify"
        ? "Add guidance for the next attempt, or pick an option above…"
        : placeholderFor(waiting?.kind, !!run, finished),
    send,
    undeliverable,
  };
}

function placeholderFor(
  kind: "question" | "limit" | "paused" | undefined,
  isWorkflow: boolean,
  finished: boolean,
): string | undefined {
  switch (kind) {
    case "question":
      return "Answer the stage's question…";
    case "paused":
      return "Add guidance for the next stage, then send to resume…";
    case "limit":
      return "Add guidance for another fix round, or pick an option above…";
    default:
      if (!isWorkflow) return undefined;
      return finished
        ? "Follow up on this run — the agent continues in its checkout, without running the pipeline again…"
        : "The pipeline is running — open a stage above to message that agent.";
  }
}
