import { type KeeperPresetId, normalizeKeeperState, presetFile } from "../lib/keepers";
import type { KeeperDecision, KeeperFile, KeeperList, KeeperTaskState } from "../protocol";
import type { CoreClient } from "./client";
import type { Constructor } from "./types";

export function KeeperMethods<TBase extends Constructor<CoreClient>>(Base: TBase) {
  // ── Keeper RPCs (ADR 0030) ──
  return class extends Base {
    /**
     * The project's keeper files, an invalid one carrying its parse error, and
     * the built-in presets the daemon offers.
     */
    async listKeepers(project: string): Promise<KeeperList> {
      const result = await this.request("keepers.list", { project });
      const reply = result as Partial<KeeperList> | null;
      return {
        keepers: Array.isArray(reply?.keepers) ? reply.keepers : [],
        presets: Array.isArray(reply?.presets) ? reply.presets : [],
      };
    }

    /** Fetch a task's keeper state into `taskKeepers`; asks once more when a
     *  `task.keeper` event lands while the reply is in flight. */
    async refreshTaskKeepers(taskId: string, retry = true): Promise<void> {
      const asked = this.keeperEventSeq;
      const raw = (await this.request("keepers.state", {
        task_id: taskId,
      })) as Partial<KeeperTaskState> | null;
      if (retry && (this.keeperEventAt.get(taskId) ?? 0) > asked) {
        return this.refreshTaskKeepers(taskId, false);
      }
      this.setState({
        taskKeepers: { ...this.state.taskKeepers, [taskId]: normalizeKeeperState(taskId, raw) },
      });
    }

    async dismissKeeperFinding(taskId: string, findingId: string, reason?: string) {
      await this.request("keepers.dismiss", {
        finding_id: findingId,
        reason: reason?.trim() || null,
        task_id: taskId,
      });
      await this.refreshTaskKeepers(taskId);
    }

    /**
     * Accept the fixer's reply to a finding: a rebuttal dismisses it with the agent's
     * reason, a stale finding is fixed.
     * @param taskId The task.
     * @param findingId The finding the agent answered.
     */
    async acceptKeeperReply(taskId: string, findingId: string) {
      await this.request("keepers.acceptReply", { finding_id: findingId, task_id: taskId });
      await this.refreshTaskKeepers(taskId);
    }

    /** `rounds` and `note` apply to `extend` only. */
    async decideKeeper(
      taskId: string,
      keeperId: string,
      decision: KeeperDecision,
      options: { rounds?: number; note?: string } = {},
    ) {
      await this.request("keepers.decide", {
        decision,
        keeper_id: keeperId,
        note: decision === "extend" ? options.note?.trim() || null : null,
        rounds: decision === "extend" ? (options.rounds ?? null) : null,
        task_id: taskId,
      });
      await this.refreshTaskKeepers(taskId);
    }

    async setKeeperSwitch(taskId: string, keeperId: string, on: boolean) {
      await this.request("keepers.setSwitch", { keeper_id: keeperId, on, task_id: taskId });
      await this.refreshTaskKeepers(taskId);
    }

    /**
     * Send a keeper's open findings to the task's agent as one fix turn.
     * @param taskId The task.
     * @param keeperId The keeper whose findings are sent.
     */
    async sendKeeperFindings(taskId: string, keeperId: string) {
      await this.request("keepers.sendFindings", { keeper_id: keeperId, task_id: taskId });
      await this.refreshTaskKeepers(taskId);
    }

    /**
     * Run every ready keeper that is on for the task, on its HEAD now.
     * @param taskId The task.
     * @returns `head`, the HEAD the keepers check (null when the reply has none), and
     *   `started`, the ids of the keepers started; one already checking is not restarted.
     */
    async checkReadyKeepers(taskId: string): Promise<{ head: string | null; started: string[] }> {
      const result = await this.request("keepers.checkReady", { task_id: taskId });
      const reply = result as { head?: string; started?: string[] } | null;
      return {
        head: typeof reply?.head === "string" ? reply.head : null,
        started: Array.isArray(reply?.started) ? reply.started : [],
      };
    }

    /**
     * One keeper file's raw text and fingerprint.
     * @param project The project whose checkout holds the file.
     * @param keeperId The keeper's file stem.
     * @returns The file; an empty text and a null fingerprint when none has that id.
     */
    async readKeeper(project: string, keeperId: string): Promise<KeeperFile> {
      return (await this.request("keepers.read", { keeper_id: keeperId, project })) as KeeperFile;
    }

    /**
     * Write a keeper file through the daemon, which refuses a stale `base` and a
     * text that is not a valid keeper.
     * @param project The project whose checkout holds the file.
     * @param keeperId The keeper's file stem; the daemon picks the path.
     * @param text The whole new file.
     * @param base The fingerprint the edit started from; null creates the file.
     * @returns The fingerprint of the written file.
     */
    async saveKeeper(
      project: string,
      keeperId: string,
      text: string,
      base: string | null,
    ): Promise<string> {
      const reply = (await this.request("keepers.save", {
        base,
        keeper_id: keeperId,
        project,
        text,
      })) as { fingerprint: string };
      return reply.fingerprint;
    }

    /** Write a built-in keeper's two-line file into the project's checkout. */
    async addKeeper(project: string, preset: KeeperPresetId) {
      await this.saveKeeper(project, preset, presetFile(preset).content, null);
    }
  };
}
