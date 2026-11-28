import { appendCoalescedUpdates, coalesceUpdates } from "../lib/sessionStream";
import { stampSessionHistoryStartTimes } from "../lib/sessionTiming";
import type { SessionUpdate } from "../protocol";
import { DaemonStore } from "./store";

const SESSION_BATCH_MS = 50;

export class DaemonSessionStream extends DaemonStore {
  private pendingSessionUpdates = new Map<string, SessionUpdate[]>();
  private sessionBatchTimer: ReturnType<typeof setTimeout> | undefined;

  protected appendUpdate(taskId: string, update: SessionUpdate) {
    this.queueSessionUpdate(taskId, update);
    this.flushSessionUpdates();
  }

  protected queueSessionUpdate(taskId: string, update: SessionUpdate) {
    const stamped = this.stampSessionUpdate(taskId, update);
    const queued = this.pendingSessionUpdates.get(taskId);
    if (queued) queued.push(stamped);
    else this.pendingSessionUpdates.set(taskId, [stamped]);

    if (update.kind === "turn_ended") this.flushSessionUpdates();
    else this.sessionBatchTimer ??= setTimeout(() => this.flushSessionUpdates(), SESSION_BATCH_MS);
  }

  protected discardSessionUpdates(taskId: string) {
    this.pendingSessionUpdates.delete(taskId);
    if (this.pendingSessionUpdates.size === 0) {
      clearTimeout(this.sessionBatchTimer);
      this.sessionBatchTimer = undefined;
    }
  }

  protected takeSessionUpdates(taskId: string): SessionUpdate[] {
    const existing = this.state.sessionUpdates[taskId] ?? [];
    const pending = this.pendingSessionUpdates.get(taskId);
    if (!pending) return existing;
    this.discardSessionUpdates(taskId);
    return appendCoalescedUpdates(existing, pending);
  }

  protected flushSessionUpdates() {
    if (this.pendingSessionUpdates.size === 0) return;
    const sessionUpdates = { ...this.state.sessionUpdates };
    for (const taskId of this.pendingSessionUpdates.keys()) {
      sessionUpdates[taskId] = this.takeSessionUpdates(taskId);
    }
    this.setState({ sessionUpdates });
  }

  private stampSessionUpdate(taskId: string, update: SessionUpdate): SessionUpdate {
    if (update.kind !== "tool_call") return update;
    const key = `${taskId}\0${update.tool_call_id}`;
    const startedAt = update.started_at ?? this.toolCallStarts.get(key) ?? Date.now();
    if (update.status === "completed" || update.status === "failed") {
      this.toolCallStarts.delete(key);
    } else {
      this.toolCallStarts.set(key, startedAt);
    }
    return update.started_at === startedAt ? update : { ...update, started_at: startedAt };
  }

  protected stampSessionHistories(histories: Record<string, SessionUpdate[]>) {
    this.toolCallStarts.clear();
    return Object.fromEntries(
      Object.entries(histories).map(([taskId, updates]) => {
        const stamped = stampSessionHistoryStartTimes(coalesceUpdates(updates));
        for (const update of stamped) {
          if (
            update.kind === "tool_call" &&
            update.status !== "completed" &&
            update.status !== "failed" &&
            update.started_at !== undefined
          ) {
            this.toolCallStarts.set(`${taskId}\0${update.tool_call_id}`, update.started_at);
          }
        }
        return [taskId, stamped];
      }),
    );
  }
}
