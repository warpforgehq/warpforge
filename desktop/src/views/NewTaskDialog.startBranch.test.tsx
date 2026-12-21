import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { daemon } from "../daemon";
import type { AgentConfig, Snapshot } from "../protocol";
import { useUi } from "../store/ui";
import NewTaskDialog from "./NewTaskDialog";

const claude: AgentConfig = {
  acpCommand: "claude",
  displayName: "Claude",
  enabled: true,
  id: "claude",
  models: [],
};

const snapshot: Snapshot = {
  agents: [claude],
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

const merged = {
  number: 12,
  state: "merged",
  title: "Old work",
  url: "https://github.com/o/r/pull/12",
};

let refuse: string | null = null;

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

function calls(method: string): number {
  return vi.mocked(daemon.request).mock.calls.filter(([name]) => name === method).length;
}

async function start(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByPlaceholderText("What should the agent do?"), "Fix it");
  await user.click(screen.getByRole("button", { name: "Start task" }));
}

beforeEach(() => {
  localStorage.clear();
  refuse = null;
  useUi.setState({ autoNameTasks: false, newTaskWorktree: false, openTaskId: null });
  vi.spyOn(daemon, "request").mockImplementation(async (method, params) => {
    if (method === "task.create") {
      if (refuse) throw new Error(refuse);
      return { taskId: "created-task" };
    }
    if (method === "git.branches") {
      return {
        branches: ["feature/old", "develop", "held", "warpforge/task/t_1"],
        current: "feature/old",
        remotes: [],
        worktrees: [{ branch: "held", path: "/elsewhere", primary: false }],
      };
    }
    if (method === "git.branchPull") {
      return (params as { branch: string }).branch === "feature/old" ? merged : null;
    }
    return {};
  });
  vi.spyOn(daemon, "workflowList").mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  useUi.setState({ openTaskId: null });
});

describe("NewTaskDialog starting branch", () => {
  it("keeps the current branch unless another is picked", async () => {
    const user = userEvent.setup();
    renderDialog();

    const chip = await screen.findByRole("button", { name: "Starting branch" });
    await waitFor(() => expect(chip).toHaveTextContent("feature/old"));
    await start(user);
    await waitFor(() => expect(calls("task.create")).toBe(1));
    expect(createParams().checkout_branch).toBeUndefined();
  });

  it("switches to an existing local branch, never to a task or worktree branch", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole("button", { name: "Starting branch" }));
    expect(screen.queryByRole("menuitem", { name: /warpforge\/task/ })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^held/ })).toHaveAttribute("data-disabled");
    await user.click(screen.getByRole("menuitem", { name: "develop" }));
    expect(screen.getByRole("button", { name: "Starting branch" })).toHaveTextContent("develop");

    await start(user);
    await waitFor(() =>
      expect(createParams().checkout_branch).toEqual({
        from: "feature/old",
        to: { branch: "develop", kind: "existing" },
      }),
    );
  });

  it("warns about a merged pull request and starts fresh in one click", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole("button", { name: /PR #12 merged · Start fresh/ }));
    expect(screen.getByRole("button", { name: "Starting branch" })).toHaveTextContent("New branch");
    expect(screen.queryByRole("button", { name: /PR #12 merged/ })).not.toBeInTheDocument();

    await start(user);
    await waitFor(() =>
      expect(createParams().checkout_branch).toEqual({
        from: "feature/old",
        to: { kind: "fresh" },
      }),
    );
  });

  it("keeps the prompt and reloads the branches when the switch is refused", async () => {
    refuse = "your project folder has uncommitted changes or untracked files";
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole("button", { name: "Starting branch" }));
    await user.click(screen.getByRole("menuitem", { name: "develop" }));
    const before = calls("git.branches");
    await start(user);

    await waitFor(() => expect(calls("git.branches")).toBeGreaterThan(before));
    expect(screen.getByPlaceholderText("What should the agent do?")).toHaveValue("Fix it");
  });

  it("offers no starting branch for a worktree task", async () => {
    useUi.setState({ newTaskWorktree: true });
    renderDialog();

    expect(await screen.findByRole("button", { name: "Worktree base" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Starting branch" })).not.toBeInTheDocument();
  });
});
