import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { selectSidebarState } from "../components/Sidebar/state";
import type { DaemonEvent, SessionUpdate } from "../protocol";
import { DaemonClient } from "./index";

class TestClient extends DaemonClient {
  receive(event: DaemonEvent) {
    this.applyEvent(event);
  }

  update(taskId: string, update: SessionUpdate) {
    this.receive({ data: { task_id: taskId, update }, event: "session.update" });
  }
}

let client: TestClient;

beforeEach(() => {
  vi.useFakeTimers();
  client = new TestClient();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("session updates", () => {
  it("writes to the store once for a burst of 120 streaming chunks", () => {
    const onWrite = vi.fn<() => void>();
    client.subscribe(onWrite);
    const sidebar = selectSidebarState(client.getState());

    for (let index = 0; index < 120; index++) {
      client.update("t1", { kind: "agent_text", text: String(index) });
    }
    expect(onWrite).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(client.getState().sessionUpdates.t1).toEqual([
      { kind: "agent_text", text: Array.from({ length: 120 }, (_, i) => i).join("") },
    ]);
    expect(selectSidebarState(client.getState())).toBe(sidebar);
  });

  it("folds updates in arrival order and flushes all queued tasks on turn end", () => {
    const onWrite = vi.fn<() => void>();
    client.subscribe(onWrite);
    const tool = {
      kind: "tool_call",
      started_at: 10,
      status: "pending",
      title: "Read a file",
      tool_call_id: "read",
      tool_kind: "read",
    } as const;
    const end = { kind: "turn_ended", stop_reason: "end_turn" } as const;

    client.update("t1", { kind: "agent_text", text: "One" });
    client.update("t2", { kind: "agent_text", text: "Other" });
    client.update("t1", tool);
    client.update("t1", { kind: "agent_thought", text: "Thinking" });
    client.update("t1", { ...tool, status: "completed" });
    client.update("t1", { kind: "agent_text", text: "Two" });
    client.update("t1", { kind: "agent_text", text: "!" });
    client.update("t1", end);

    expect(client.getState().sessionUpdates).toEqual({
      t1: [
        { kind: "agent_text", text: "One" },
        { ...tool, status: "completed" },
        { kind: "agent_thought", text: "Thinking" },
        { kind: "agent_text", text: "Two!" },
        end,
      ],
      t2: [{ kind: "agent_text", text: "Other" }],
    });
    vi.advanceTimersByTime(50);
    expect(onWrite).toHaveBeenCalledTimes(1);
  });

  it("leaves another task's transcript untouched when one task streams", () => {
    client.update("t1", { kind: "agent_text", text: "Hello" });
    client.update("t2", { kind: "agent_text", text: "Other" });
    vi.advanceTimersByTime(50);
    const before = client.getState().sessionUpdates;

    client.update("t1", { kind: "agent_text", text: "!" });
    vi.advanceTimersByTime(50);

    const after = client.getState().sessionUpdates;
    expect(after.t1).not.toBe(before.t1);
    expect(after.t1).toEqual([{ kind: "agent_text", text: "Hello!" }]);
    expect(after.t2).toBe(before.t2);
  });

  it("updates the sidebar projection when a permission arrives", () => {
    const sidebar = selectSidebarState(client.getState());
    const request = {
      kind: "permission_request",
      options: ["allow", "deny"],
      request_id: "request",
      title: "Read this file?",
    } satisfies SessionUpdate;
    client.update("t1", request);
    vi.advanceTimersByTime(50);

    const withPermission = selectSidebarState(client.getState());
    expect(withPermission).not.toBe(sidebar);
    expect(withPermission.sessionUpdates.t1).toEqual([request]);

    client.update("t1", { kind: "agent_text", text: "Thinking" });
    vi.advanceTimersByTime(50);
    expect(selectSidebarState(client.getState())).toBe(withPermission);
  });

  it("merges queued updates with a history reply without duplicating the overlap", async () => {
    const saved = { kind: "agent_text", text: "Saved" } as const;
    vi.spyOn(client, "sessionHistory").mockResolvedValue([saved]);
    const loading = client.loadSessionHistory("t1");
    client.update("t1", saved);
    const tail = { kind: "agent_thought", text: "Still thinking" } as const;
    client.update("t1", tail);
    await loading;
    vi.advanceTimersByTime(50);

    expect(client.getState().sessionUpdates.t1).toEqual([saved, tail]);
  });

  it("drops queued updates and a late history reply when their task is removed", async () => {
    const discarded = { kind: "agent_text", text: "Discard me" } as const;
    vi.spyOn(client, "sessionHistory").mockResolvedValue([discarded]);
    const loading = client.loadSessionHistory("t1");
    client.update("t1", discarded);
    client.receive({ data: { id: "t1" }, event: "task.removed" });
    await loading;
    vi.advanceTimersByTime(50);

    expect(client.getState().sessionUpdates.t1).toBeUndefined();
  });
});
