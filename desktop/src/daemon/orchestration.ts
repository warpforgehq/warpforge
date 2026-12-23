import type { WorkflowDecision, WorkflowMeta } from "../protocol";
import type { CoreClient } from "./client";
import type { Constructor } from "./types";

export function OrchestrationMethods<TBase extends Constructor<CoreClient>>(Base: TBase) {
  return class extends Base {
    // ── Workflow RPCs ──

    /** Workflows selectable for a project: its own files plus built-ins. */
    async workflowList(project: string): Promise<WorkflowMeta[]> {
      const result = await this.request("workflow.list", { project });
      const workflows = (result as { workflows?: WorkflowMeta[] })?.workflows;
      return Array.isArray(workflows) ? workflows : [];
    }

    /** Copy a built-in workflow into the project so it can be customized. */
    async workflowEject(project: string, id: string): Promise<string> {
      const result = await this.request("workflow.eject", { id, project });
      return (result as { path?: string })?.path ?? "";
    }

    /** Soft-pause a pipeline: the running stage finishes, the next won't start. */
    async workflowPause(task: string): Promise<void> {
      await this.request("workflow.pause", { task });
    }

    /** Resume a paused pipeline; `note` reaches the next stage as guidance. */
    async workflowResume(task: string, note?: string): Promise<void> {
      await this.request("workflow.resume", { note, task });
    }

    /** Answer a stage's pending question. `barrierId` is the `waiting.barrierId`
     *  the answer was written against; a stale id is refused. */
    async workflowReply(task: string, message: string, barrierId?: string): Promise<void> {
      await this.request("workflow.reply", { barrier_id: barrierId, message, task });
    }

    /** Decide what an out-of-rounds pipeline does next. */
    async workflowDecide(
      task: string,
      decision: WorkflowDecision,
      opts?: { rounds?: number; note?: string; barrierId?: string },
    ): Promise<void> {
      await this.request("workflow.decide", {
        barrier_id: opts?.barrierId,
        decision,
        note: opts?.note,
        rounds: opts?.rounds,
        task,
      });
    }

    /** The bytes of one screenshot a verify stage kept as evidence. */
    async workflowEvidence(
      task: string,
      name: string,
    ): Promise<{ contentType: string; dataBase64: string }> {
      return (await this.request("workflow.evidence", { name, task })) as {
        contentType: string;
        dataBase64: string;
      };
    }
  };
}
