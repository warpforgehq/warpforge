import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { daemon } from "@/daemon";
import { dictation } from "@/lib/dictation";
import type { Snapshot } from "@/protocol";
import { useUi } from "@/store/ui";
import { useVoice } from "@/store/voice";

import NewTaskDialog from "./NewTaskDialog";

const snapshot: Snapshot = {
  agents: [
    { id: "claude", displayName: "Claude", enabled: true, acpCommand: "claude", models: [] },
  ],
  projects: [
    { name: "demo", path: "/workspace/demo", portRange: [4000, 4099], declaredServices: [] },
  ],
  portforwards: [],
  services: [],
  tasks: [],
  terminals: [],
};

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NewTaskDialog open defaultProject="demo" onOpenChange={() => {}} snapshot={snapshot} />
    </QueryClientProvider>,
  );
}

describe("New Task dictation", () => {
  beforeEach(() => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    useUi.setState({ autoNameTasks: false, newTaskWorktree: false });
    useVoice.setState({
      customWords: "worktree",
      keepRecording: false,
      projectWords: { demo: "deploy = деплой", other: "private" },
    });
    vi.spyOn(daemon, "workflowList").mockResolvedValue([]);
    vi.spyOn(daemon, "request").mockImplementation(async (method) => {
      if (method === "task.create") return { taskId: "created" };
      if (method === "git.branches") return { branches: ["main"], current: "main" };
      return [];
    });
    vi.spyOn(dictation, "models").mockResolvedValue([
      {
        id: "whisper-small",
        label: "Whisper Small",
        description: "",
        role: "asr",
        languages: [],
        sizeBytes: 1,
        installed: true,
        isDefault: false,
        results: null,
      },
    ]);
    vi.spyOn(dictation, "start").mockResolvedValue(undefined);
    vi.spyOn(dictation, "cancel").mockResolvedValue(undefined);
    vi.spyOn(dictation, "onLevel").mockResolvedValue(() => {});
    vi.spyOn(dictation, "onLimit").mockResolvedValue(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useVoice.setState({ customWords: "", projectWords: {}, keepRecording: false });
  });

  it("inserts dictated text and passes vocabulary from the selected project", async () => {
    useVoice.getState().setKeepRecording(true);
    const stop = vi.spyOn(dictation, "stop").mockResolvedValue("Перевір deploy");
    const user = userEvent.setup();
    renderDialog();
    await screen.findAllByText("main");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    await user.click(screen.getByRole("button", { name: "Stop dictation" }));

    await waitFor(() =>
      expect(screen.getByPlaceholderText("What should the agent do?")).toHaveValue(
        "Перевір deploy",
      ),
    );
    expect(stop).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        customWords: "worktree",
        keepRecording: true,
        projectWords: "deploy = деплой",
        hints: ["demo", "main"],
      }),
    );
    expect(daemon.request).not.toHaveBeenCalledWith("task.create", expect.anything());
  });

  it("finishes recording before submitting the combined prompt", async () => {
    let finish = (_text: string) => {};
    const reply = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const stop = vi.spyOn(dictation, "stop").mockReturnValue(reply);
    const user = userEvent.setup();
    renderDialog();
    const prompt = screen.getByPlaceholderText("What should the agent do?");
    const start = screen.getByRole("button", { name: "Start task" });
    expect(start).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    expect(start).toBeEnabled();
    await user.type(prompt, "Please");
    await user.click(start);
    await screen.findByText("Transcribing…");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(daemon.request).not.toHaveBeenCalledWith("task.create", expect.anything());

    await act(async () => finish("commit the changes"));
    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ prompt: "Please commit the changes" }),
      ),
    );
    expect(
      vi.mocked(daemon.request).mock.calls.filter(([method]) => method === "task.create"),
    ).toHaveLength(1);
  });

  it("submits the typed draft when dictation hears no speech", async () => {
    vi.spyOn(dictation, "stop").mockResolvedValue("");
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByPlaceholderText("What should the agent do?"), "Typed prompt");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    await user.click(screen.getByRole("button", { name: "Start task" }));

    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ prompt: "Typed prompt" }),
      ),
    );
  });

  it("preserves the draft and explains what happened when transcription fails", async () => {
    const error = vi.spyOn(toast, "error");
    vi.spyOn(dictation, "stop").mockRejectedValue(new Error("Model unavailable"));
    const user = userEvent.setup();
    renderDialog();
    const prompt = screen.getByPlaceholderText("What should the agent do?");
    await user.type(prompt, "Typed prompt");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    await user.click(screen.getByRole("button", { name: "Start task" }));

    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("Draft kept")));
    expect(prompt).toHaveValue("Typed prompt");
    expect(daemon.request).not.toHaveBeenCalledWith("task.create", expect.anything());
  });

  it("queues Start task during transcription even with an empty draft", async () => {
    let finish = (_text: string) => {};
    const reply = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const stop = vi.spyOn(dictation, "stop").mockReturnValue(reply);
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    await user.click(screen.getByRole("button", { name: "Stop dictation" }));
    await screen.findByText("Transcribing…");
    const start = screen.getByRole("button", { name: "Start task" });
    expect(start).toBeEnabled();
    await user.click(start);
    expect(stop).toHaveBeenCalledTimes(1);

    await act(async () => finish("Dictated prompt"));
    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ prompt: "Dictated prompt" }),
      ),
    );
  });

  it("reports discarded dictation when navigating away during transcription", async () => {
    const info = vi.spyOn(toast, "info");
    let finish = (_text: string) => {};
    vi.spyOn(dictation, "stop").mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    const user = userEvent.setup();
    const { unmount } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("status", { name: "Recording" });
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await screen.findByText("Transcribing…");
    unmount();

    expect(dictation.cancel).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith("Dictation discarded.");
    await act(async () => finish("Do not send"));
    expect(daemon.request).not.toHaveBeenCalledWith("task.create", expect.anything());
  });
});
