import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TaskInfo } from "../../protocol";
import { renderSessionChat } from "./renderSessionChatForTest";

const request = vi.fn<(...args: unknown[]) => Promise<unknown>>(async (method) =>
  method === "git.branches" ? { current: "main" } : {},
);
const invoke = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();
const listeners = new Map<string, (event: { payload: unknown }) => void>();

vi.mock("../../daemon", () => ({
  daemon: {
    loadSessionHistory: async () => {},
    request: (...args: unknown[]) => request(...(args as [])),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => invoke(command, args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn<() => void>(), info: vi.fn<() => void>(), success: vi.fn<() => void>() },
}));

const task: TaskInfo = {
  agent: "claude",
  blockedReason: null,
  createdAt: 1,
  filesChanged: 0,
  id: "t_1",
  project: "warpforge",
  prompt: "do it",
  status: "running",
  tags: [],
  title: "",
  updatedAt: 1,
};

function shell(opts: { installed: boolean; transcript?: string }) {
  invoke.mockImplementation(async (command) => {
    switch (command) {
      case "dictation_models":
        return [
          {
            id: "parakeet-ultra",
            label: "Parakeet Ultra",
            description: "",
            role: "asr",
            sizeBytes: 1,
            installed: opts.installed,
            isDefault: true,
          },
        ];
      case "dictation_stop":
        return opts.transcript ?? "";
      default:
        return undefined;
    }
  });
}

function commands() {
  return invoke.mock.calls.map(([command]) => command);
}

describe("SessionChat dictation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    vi.stubGlobal("__TAURI_INTERNALS__", {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("inserts the transcript at the cursor without sending", async () => {
    shell({ installed: true, transcript: "зроби commit" });
    const user = userEvent.setup();
    renderSessionChat(task);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    await user.type(box, "Please now");
    box.setSelectionRange(6, 6);

    await user.click(screen.getByRole("button", { name: "Dictate" }));
    expect(await screen.findByRole("status", { name: "Recording" })).toBeInTheDocument();
    const id = invoke.mock.calls.find(([command]) => command === "dictation_start")?.[1]?.id;
    expect(id).toEqual(expect.any(String));
    expect(invoke).toHaveBeenCalledWith("dictation_start", { id, device: null });

    await act(async () => {
      listeners.get("dictation:level")?.({ payload: { id, level: 0.5, elapsedMs: 3_000 } });
    });
    expect(screen.getByText("0:03")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel dictation" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop dictation" }));
    await waitFor(() => expect(box.value).toBe("Please зроби commit now"));
    expect(invoke).toHaveBeenCalledWith("dictation_stop", {
      id,
      options: expect.objectContaining({
        model: "parakeet-ultra",
        language: "auto",
        languages: ["uk", "ru", "en"],
        hints: ["warpforge", "main"],
      }),
    });
    expect(request).not.toHaveBeenCalledWith("session.prompt", expect.anything());
    expect(screen.getByRole("button", { name: "Dictate" })).toBeInTheDocument();
  });

  it("cancels on Escape and leaves the draft alone", async () => {
    shell({ installed: true, transcript: "never" });
    const user = userEvent.setup();
    renderSessionChat(task);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    await user.type(box, "draft");

    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => expect(commands()).toContain("dictation_cancel"));
    expect(commands()).not.toContain("dictation_stop");
    expect(await screen.findByRole("button", { name: "Dictate" })).toBeInTheDocument();
    expect(box.value).toBe("draft");
  });

  it("discards in-flight transcription on Escape", async () => {
    shell({ installed: true });
    const originalInvoke = invoke.getMockImplementation();
    let resolve = (_text: string) => {};
    invoke.mockImplementation((command, args) =>
      command === "dictation_stop"
        ? new Promise<string>((done) => {
            resolve = done;
          })
        : originalInvoke!(command, args),
    );
    const user = userEvent.setup();
    renderSessionChat(task);
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Transcribing…");
    expect(screen.queryByRole("button", { name: "Cancel dictation" })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(commands()).toContain("dictation_cancel"));
    await act(async () => resolve("discard me"));
    expect(await screen.findByRole("button", { name: "Dictate" })).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(request).not.toHaveBeenCalledWith("session.prompt", expect.anything());
  });

  it("queues Enter during transcription and sends the combined draft once", async () => {
    shell({ installed: true });
    const invokeShell = invoke.getMockImplementation();
    let resolve = (_text: string) => {};
    invoke.mockImplementation((command, args) =>
      command === "dictation_stop"
        ? new Promise<string>((done) => {
            resolve = done;
          })
        : invokeShell!(command, args),
    );
    const user = userEvent.setup();
    renderSessionChat(task);
    const box = screen.getByRole("textbox");
    await user.type(box, "Please");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    await user.click(screen.getByRole("button", { name: "Stop dictation" }));
    await screen.findByText("Transcribing…");
    await user.type(box, "{Enter}{Enter}");

    expect(request).not.toHaveBeenCalledWith("session.prompt", expect.anything());
    await act(async () => resolve("commit the changes"));
    expect(request.mock.calls.filter(([method]) => method === "session.prompt")).toEqual([
      [
        "session.prompt",
        expect.objectContaining({ task_id: task.id, text: "Please commit the changes" }),
      ],
    ]);
  });

  it("offers the default model download when none is installed", async () => {
    shell({ installed: false });
    const user = userEvent.setup();
    renderSessionChat(task);

    await user.click(screen.getByRole("button", { name: "Dictate" }));
    const download = await screen.findByRole("button", { name: /Download/ });
    expect(commands()).not.toContain("dictation_start");

    await user.click(download);
    expect(invoke).toHaveBeenCalledWith("dictation_download", { id: "parakeet-ultra" });
  });

  it("toggles recording with ⌘⇧D in any keyboard layout", async () => {
    shell({ installed: true, transcript: "hi" });
    renderSessionChat(task);

    fireEvent.keyDown(window, { key: "в", code: "KeyD", metaKey: true, shiftKey: true });
    fireEvent.keyUp(window, { key: "Meta", code: "MetaLeft" });
    expect(await screen.findByRole("status", { name: "Recording" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "в", code: "KeyD", metaKey: true, shiftKey: true });
    await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("hi"));
  });

  it("stops on release after a push-to-talk hold", async () => {
    shell({ installed: true, transcript: "held" });
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    renderSessionChat(task);

    fireEvent.keyDown(window, { key: "D", code: "KeyD", metaKey: true, shiftKey: true });
    await screen.findByRole("status", { name: "Recording" });
    now.mockReturnValue(1_500);
    fireEvent.keyUp(window, { key: "Meta", code: "MetaLeft" });

    await waitFor(() =>
      expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("held"),
    );
    now.mockRestore();
  });
});
