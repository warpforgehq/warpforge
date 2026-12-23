import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { daemon } from "../daemon";
import type { AgentConfig, ConfigOption, Snapshot } from "../protocol";
import { useUi } from "../store/ui";
import NewTaskDialog from "./NewTaskDialog";

const model = (values: string[]): ConfigOption => ({
  category: "model",
  currentValue: values[0],
  id: "model",
  name: "Model",
  options: values.map((value) => ({ name: value, value })),
});

const claude: AgentConfig = {
  acpCommand: "claude",
  displayName: "Claude",
  enabled: true,
  id: "claude",
  models: [model(["sonnet"])],
};

const codex: AgentConfig = {
  acpCommand: "codex",
  displayName: "Codex",
  enabled: true,
  id: "codex",
  models: [model(["gpt-5"])],
};

const snapshot: Snapshot = {
  agents: [claude, codex],
  portforwards: [],
  projects: [
    {
      declaredServices: [],
      name: "warpforge",
      path: "/workspace/warpforge",
      portRange: [4000, 4099],
    },
  ],
  services: [],
  tasks: [],
  terminals: [],
};

function renderDialog() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <NewTaskDialog
        defaultProject="warpforge"
        onOpenChange={vi.fn<(open: boolean) => void>()}
        open
        snapshot={snapshot}
      />
    </QueryClientProvider>,
  );
}

function createParams(): Record<string, unknown> {
  const call = vi.mocked(daemon.request).mock.calls.find(([method]) => method === "task.create");
  return (call?.[1] ?? {}) as Record<string, unknown>;
}

beforeEach(() => {
  localStorage.clear();
  useUi.setState({ autoNameTasks: false, newTaskWorktree: false, openTaskId: null });
  vi.spyOn(daemon, "request").mockImplementation(async (method) =>
    method === "task.create" ? { taskId: "created-task" } : {},
  );
  vi.spyOn(daemon, "workflowList").mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  useUi.setState({ openTaskId: null });
});

describe("NewTaskDialog without an advisor choice", () => {
  it.each([false, true])(
    "starts a lead with worktree=%s and offers no advisor",
    async (worktree) => {
      useUi.setState({ newTaskWorktree: worktree });
      const user = userEvent.setup();
      renderDialog();

      expect(screen.queryByRole("button", { name: /advisor/i })).toBeNull();
      expect(screen.getByText(/delegates or starts a review workflow/)).toHaveTextContent(
        "Ask for a second opinion any time.",
      );
      await user.type(screen.getByPlaceholderText("What should the agent do?"), "Go");
      await user.click(screen.getByRole("button", { name: "Start task" }));

      await waitFor(() => expect(createParams().prompt).toBe("Go"));
      expect(createParams()).not.toHaveProperty("advisor");
      expect(createParams().tags).toContain("lead");
      expect(createParams().worktree).toBe(worktree);
    },
  );
});
