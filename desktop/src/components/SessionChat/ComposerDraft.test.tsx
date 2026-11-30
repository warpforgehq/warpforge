import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TaskInfo } from "../../protocol";
import { renderSessionChat } from "./renderSessionChatForTest";

const request = vi.fn<(...args: unknown[]) => Promise<unknown>>(async (method) =>
  method === "git.branches" ? { current: "main" } : {},
);

vi.mock("../../daemon", () => ({
  daemon: {
    loadSessionHistory: async () => {},
    request: (...args: unknown[]) => request(...(args as [])),
  },
}));

function task(id: string): TaskInfo {
  return {
    agent: "claude",
    blockedReason: null,
    createdAt: 1,
    filesChanged: 0,
    id,
    project: "warpforge",
    prompt: "do it",
    status: "running",
    tags: [],
    title: "",
    updatedAt: 1,
  };
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");

describe("SessionChat composer draft", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps unsent text for the same task across remounts", async () => {
    const user = userEvent.setup();
    const first = renderSessionChat(task("t_1"));
    await user.type(box(), "ask later");
    first.unmount();

    const other = renderSessionChat(task("t_2"));
    expect(box().value).toBe("");
    other.unmount();

    renderSessionChat(task("t_1"));
    expect(box().value).toBe("ask later");
  });

  it("clears the draft once the message is sent", async () => {
    const user = userEvent.setup();
    const first = renderSessionChat(task("t_1"));
    await user.type(box(), "send me{Enter}");
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "session.prompt",
        expect.objectContaining({ task_id: "t_1", text: "send me" }),
      ),
    );
    await waitFor(() => expect(box().value).toBe(""));
    first.unmount();

    renderSessionChat(task("t_1"));
    expect(box().value).toBe("");
  });
});
