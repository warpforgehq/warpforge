import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { devicePreferenceDefaults } from "@/store/ui/devicePreferences";

import { daemon } from "../daemon";
import type { AgentConfig, ConfigOption, Snapshot } from "../protocol";
import { useUi } from "../store/ui";
import NewTaskDialog from "./NewTaskDialog";

const project = {
  declaredServices: [],
  name: "warpforge",
  path: "/workspace/warpforge",
  portRange: [4000, 4099] as [number, number],
};

const otherProject = {
  ...project,
  name: "lingoverse",
  path: "/workspace/lingoverse",
  portRange: [4100, 4199] as [number, number],
};

const modelOption: ConfigOption = {
  category: "model",
  currentValue: "default-model",
  id: "model",
  name: "Model",
  options: [
    { name: "Default model", value: "default-model" },
    { name: "Sonnet", value: "sonnet" },
  ],
};

const effortOption: ConfigOption = {
  category: "thought_level",
  currentValue: "default-effort",
  id: "reasoning_effort",
  name: "Reasoning effort",
  options: [
    { name: "Default effort", value: "default-effort" },
    { name: "High", value: "high" },
  ],
};

const agent: AgentConfig = {
  acpCommand: "claude",
  displayName: "Claude",
  enabled: true,
  id: "claude",
  models: [modelOption, effortOption],
};

const codex: AgentConfig = {
  acpCommand: "codex",
  displayName: "Codex",
  enabled: true,
  id: "codex",
  models: [],
};

const snapshot: Snapshot = {
  agents: [agent, codex],
  portforwards: [],
  projects: [project, otherProject],
  services: [],
  tasks: [],
  terminals: [],
};

function renderDialog(onOpenChange = vi.fn<(open: boolean) => void>(), data = snapshot) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    onOpenChange,
    ...render(
      <QueryClientProvider client={queryClient}>
        <NewTaskDialog
          defaultProject="warpforge"
          onOpenChange={onOpenChange}
          open
          snapshot={data}
        />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    autoNameTasks: false,
    newTaskWorktree: false,
    openTaskId: null,
    textGenAgentId: null,
    textGenModel: null,
  });

  vi.spyOn(daemon, "request").mockImplementation(async (method) => {
    if (method === "file.list") return [{ changed: false, path: "src/app.ts" }];
    if (method === "task.create") return { taskId: "created-task" };
    if (method === "git.branches") {
      return {
        branches: ["main", "develop", "warpforge/task/t_1"],
        current: "main",
        remotes: ["origin/main", "origin/feature/login"],
      };
    }
    return {};
  });
  vi.spyOn(daemon, "workflowList").mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  useUi.setState({
    openTaskId: null,
    panelScope: null,
    pickers: devicePreferenceDefaults.pickers,
  });
});

describe("NewTaskDialog", () => {
  it("puts run context above the prompt while keeping model controls in the composer", () => {
    renderDialog();

    const modes = screen.getByRole("radiogroup", { name: "Execution mode" });
    const prompt = screen.getByPlaceholderText("What should the agent do?");
    expect(modes.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model: Default" })).toBeInTheDocument();
  });

  it("preselects the saved default agent and model for a new task", async () => {
    useUi.getState().setDefaultAgent("codex");
    useUi.getState().setDefaultModel("sonnet");
    renderDialog(undefined, { ...snapshot, agents: [agent, { ...codex, models: [modelOption] }] });

    expect(screen.getByRole("button", { name: "Harness" })).toHaveTextContent("Codex");
    expect(screen.getByRole("button", { name: "Model: Sonnet" })).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(
      screen.getByPlaceholderText("What should the agent do?"),
      "Start with my defaults",
    );
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ agent: "codex", default_model: "sonnet" }),
      ),
    );
  });

  it("offers a custom model before the agent advertises a model list", async () => {
    useUi.getState().setDefaultAgent("codex");
    useUi.getState().setCustomModel("codex", "provider/custom-v2", true);
    renderDialog();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Model: Default" }));
    fireEvent.mouseDown(screen.getByRole("button", { name: "provider/custom-v2" }));
    expect(screen.getByRole("button", { name: "Model: provider/custom-v2" })).toBeInTheDocument();

    await user.type(
      screen.getByPlaceholderText("What should the agent do?"),
      "Try the custom model",
    );
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ default_model: "provider/custom-v2" }),
      ),
    );
  });

  it("shows inherited model when agent has a remembered lastModel", () => {
    const withLastModel: Snapshot = {
      ...snapshot,
      agents: [{ ...agent, lastModel: "sonnet" }, codex],
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <NewTaskDialog
          defaultProject="warpforge"
          onOpenChange={vi.fn<(open: boolean) => void>()}
          open
          snapshot={withLastModel}
        />
      </QueryClientProvider>,
    );
    expect(container.textContent).toContain("Sonnet (inherited)");
    expect(screen.getByRole("button", { name: "Reasoning effort: Default" })).toBeInTheDocument();
  });

  it("offers Agent and Factory as the only modes", () => {
    renderDialog();

    const group = screen.getByRole("radiogroup", { name: "Execution mode" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((radio) => radio.textContent),
    ).toEqual(["Agent", "Factory"]);
    expect(screen.getByRole("radio", { name: "Agent" })).toBeChecked();
    expect(screen.queryByText("How this run works")).not.toBeInTheDocument();
  });

  it("tags an agent task as a lead and keeps the picked worktree", async () => {
    const user = userEvent.setup();
    useUi.setState({ newTaskWorktree: true });
    renderDialog();

    await user.type(screen.getByPlaceholderText("What should the agent do?"), "Go");
    await user.click(screen.getByRole("button", { name: "Start task" }));

    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ tags: ["lead"], worktree: true }),
      ),
    );
  });

  it("preserves create payload and opens returned task", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    const prompt = screen.getByPlaceholderText("What should the agent do?");

    await user.type(prompt, "Review @src/app.ts");
    await screen.findByText("src/app.ts");
    await user.type(screen.getByLabelText("Tags"), "bug, frontend");

    await user.click(screen.getByRole("button", { name: "Model: Default" }));
    await user.click(screen.getByRole("button", { name: "Sonnet" }));
    await user.click(screen.getByRole("button", { name: "Reasoning effort: Default" }));
    await user.click(screen.getByRole("button", { name: "High" }));
    await user.click(screen.getByRole("button", { name: "Start task" }));

    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith("task.create", {
        agent: "claude",
        attachments: [{ path: "src/app.ts", type: "file" }],
        config_overrides: { reasoning_effort: "high" },
        default_model: "sonnet",
        include_runtime_context: true,
        project: "warpforge",
        prompt: "Review @src/app.ts",
        tags: ["bug", "frontend", "lead"],
        workflow: undefined,
        worktree: false,
      }),
    );
    expect(useUi.getState().openTaskId).toBe("created-task");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("switches to No project on each request, even when already open", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (noProjectRequest: object | null) => (
      <QueryClientProvider client={queryClient}>
        <NewTaskDialog
          defaultProject="warpforge"
          onOpenChange={vi.fn<(open: boolean) => void>()}
          open
          snapshot={snapshot}
          noProjectRequest={noProjectRequest}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(view({}));
    expect(screen.getByRole("heading").textContent).toBe(
      "What should we explore without a project?",
    );

    await user.click(screen.getByRole("button", { name: "Project" }));
    await user.click(screen.getByRole("menuitem", { name: /warpforge/ }));
    expect(screen.getByRole("heading").textContent).toBe("What should we build in warpforge?");

    rerender(view({}));
    expect(screen.getByRole("heading").textContent).toBe(
      "What should we explore without a project?",
    );
  });

  it("keeps the prompt and harness when the project changes", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Harness" }));
    await user.click(screen.getByRole("menuitem", { name: "Codex" }));
    await user.type(screen.getByPlaceholderText("What should the agent do?"), "Ship it");

    await user.click(screen.getByRole("button", { name: "Project" }));
    await user.click(screen.getByRole("menuitem", { name: "lingoverse" }));

    // Realising the project was wrong must not cost the rest of the setup.
    expect(screen.getByRole("button", { name: "Harness" })).toHaveTextContent("Codex");
    expect(screen.getByPlaceholderText("What should the agent do?")).toHaveValue("Ship it");

    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ agent: "codex", project: "lingoverse", prompt: "Ship it" }),
      ),
    );
  });

  it("keeps the harness's model picks when the project changes", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Model: Default" }));
    await user.click(screen.getByRole("button", { name: "Sonnet" }));

    await user.click(screen.getByRole("button", { name: "Project" }));
    await user.click(screen.getByRole("menuitem", { name: "lingoverse" }));

    expect(screen.getByRole("button", { name: "Model: Sonnet" })).toBeInTheDocument();
  });

  it("drops the harness's own config picks when the harness changes", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "Model: Default" }));
    await user.click(screen.getByRole("button", { name: "Sonnet" }));
    expect(screen.getByRole("button", { name: "Model: Sonnet" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Harness" }));
    await user.click(screen.getByRole("menuitem", { name: "Codex" }));

    expect(screen.queryByRole("button", { name: "Model: Sonnet" })).not.toBeInTheDocument();
  });

  it("remembers the worktree toggle across dialog opens", async () => {
    const user = userEvent.setup();
    const first = renderDialog();
    expect(useUi.getState().newTaskWorktree).toBe(false);

    await user.click(screen.getByRole("button", { name: "Worktree" }));
    expect(useUi.getState().newTaskWorktree).toBe(true);
    first.unmount();

    // Reopening must not reset the choice back to the default.
    renderDialog();
    expect(screen.getByRole("button", { name: "Worktree" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.type(screen.getByPlaceholderText("What should the agent do?"), "Ship it");
    await user.click(screen.getByRole("button", { name: "Start task" }));

    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ worktree: true }),
      ),
    );
  });

  it("hides the base picker until the task runs in a worktree", async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(screen.queryByRole("button", { name: "Worktree base" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Worktree" }));
    expect(await screen.findByRole("button", { name: "Worktree base" })).toHaveTextContent(
      "From main",
    );
  });

  it("starts a worktree from origin's latest", async () => {
    const user = userEvent.setup();
    useUi.setState({ newTaskWorktree: true });
    renderDialog();

    await user.click(await screen.findByRole("button", { name: "Worktree base" }));
    await user.click(screen.getByRole("menuitem", { name: /Latest from origin/ }));
    expect(screen.getByRole("button", { name: "Worktree base" })).toHaveTextContent("From origin");

    await user.type(screen.getByPlaceholderText("What should the agent do?"), "Ship it");
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ worktree: true, worktree_base: { kind: "origin" } }),
      ),
    );
  });

  it("checks out an existing remote branch, hiding task branches", async () => {
    const user = userEvent.setup();
    useUi.setState({ newTaskWorktree: true });
    renderDialog();

    await user.click(await screen.findByRole("button", { name: "Worktree base" }));
    await user.click(screen.getByRole("tab", { name: "Existing branch" }));
    expect(screen.queryByRole("menuitem", { name: /warpforge\/task/ })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^main/ })).toHaveAttribute("data-disabled");
    await user.type(screen.getByRole("textbox", { name: "Search" }), "login");
    await user.click(screen.getByRole("menuitem", { name: "origin/feature/login" }));

    expect(screen.getByRole("button", { name: "Worktree base" })).toHaveTextContent(
      "On origin/feature/login",
    );
    await user.type(screen.getByPlaceholderText("What should the agent do?"), "Fix it");
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({
          worktree_base: { branch: "origin/feature/login", kind: "existing" },
        }),
      ),
    );
  });

  it("starts on a pull request's branch", async () => {
    const user = userEvent.setup();
    useUi.setState({ newTaskWorktree: true });
    vi.spyOn(daemon, "listPulls").mockResolvedValue([
      {
        assignees: [],
        baseRefName: "main",
        createdAt: 0,
        draft: false,
        headRefName: "fix-typo",
        labels: [],
        number: 42,
        project: "warpforge",
        repo: "acme/warpforge",
        state: "open",
        title: "Fix the typo",
        updatedAt: 0,
        url: "https://github.com/acme/warpforge/pull/42",
      },
    ]);
    renderDialog();

    await user.click(await screen.findByRole("button", { name: "Worktree base" }));
    await user.click(screen.getByRole("tab", { name: "Pull request" }));
    await user.click(await screen.findByRole("menuitem", { name: /#42 Fix the typo/ }));
    expect(screen.getByRole("button", { name: "Worktree base" })).toHaveTextContent("PR #42");

    await user.type(screen.getByPlaceholderText("What should the agent do?"), "Review");
    await user.click(screen.getByRole("button", { name: "Start task" }));
    await waitFor(() =>
      expect(daemon.request).toHaveBeenCalledWith(
        "task.create",
        expect.objectContaining({ worktree_base: { kind: "pullRequest", number: 42 } }),
      ),
    );
  });

  it("offers only a space's projects and opens on one of them", async () => {
    const user = userEvent.setup();
    useUi.setState({
      panelScope: { kind: "space", id: "s1" },
      selectedProjectId: "warpforge",
    });
    const spaced: Snapshot = {
      ...snapshot,
      spaces: [{ id: "s1", name: "Work", members: [{ kind: "project", name: "lingoverse" }] }],
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NewTaskDialog
          defaultProject={null}
          onOpenChange={vi.fn<() => void>()}
          open
          snapshot={spaced}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading")).toHaveTextContent("What should we build in lingoverse?");
    await user.click(screen.getByRole("button", { name: "Project" }));
    expect(screen.getByRole("menuitem", { name: "lingoverse" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "warpforge" })).not.toBeInTheDocument();
  });
});
