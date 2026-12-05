import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { daemon } from "@/daemon";
import { normalizeRunnerStatus } from "@/daemon/runner";
import { openExternalLink } from "@/lib/externalLinks";
import {
  EMPTY_SNAPSHOT,
  type DaemonEvent,
  type Snapshot,
  type TaskInfo,
  type TaskPullRequest,
  type TerminalInfo,
} from "@/protocol";
import { useSmithsStore } from "@/store/smiths";
import { useTabs } from "@/store/tabs";
import { smithFixture } from "@/test/smiths";

import type { SidebarTaskState } from "./Sidebar/logic";
import { SidebarTaskRow } from "./SidebarTaskRow";
import { TooltipProvider } from "./ui/tooltip";

vi.mock("@/lib/externalLinks", () => ({
  openExternalLink: vi.fn<(url: string) => Promise<void>>(),
}));

const base: TaskInfo = {
  agent: "codex",
  blockedReason: null,
  createdAt: 1,
  filesChanged: 0,
  id: "t1",
  parentTaskId: null,
  project: "demo",
  prompt: "Do the thing",
  status: "waiting",
  tags: [],
  title: "Do the thing",
  updatedAt: 1,
};

function renderRow(
  task: TaskInfo,
  childCount = 0,
  { state = "idle", active = false }: { state?: SidebarTaskState; active?: boolean } = {},
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <SidebarTaskRow
          task={task}
          state={state}
          depth={0}
          ancestorLines={[]}
          isLast
          activeLane={null}
          active={active}
          childCount={childCount}
          expanded={false}
          nowSec={0}
          onOpen={vi.fn<(id: string) => void>()}
          onToggle={vi.fn<(id: string) => void>()}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const pullRequest = (patch: Partial<TaskPullRequest> = {}): TaskPullRequest => ({
  checks: null,
  number: 52,
  state: "open",
  title: "Ship it",
  url: "https://github.com/acme/widgets/pull/52",
  ...patch,
});

type Internals = {
  applyEvent: (event: DaemonEvent) => void;
  setState: (patch: { taskPullRequests: Record<string, TaskPullRequest> }) => void;
};
const internals = daemon as unknown as Internals;

function pushPullRequest(value: TaskPullRequest) {
  act(() =>
    internals.applyEvent({
      data: { pull_request: value, task_id: "t1" },
      event: "task.pullRequest",
    }),
  );
}

function mockFactory(entries: Record<string, unknown>[], hold: unknown = null) {
  vi.spyOn(daemon, "runnerStatus").mockResolvedValue(
    normalizeRunnerStatus("demo", { entries, hold }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(openExternalLink).mockReset();
  act(() => internals.setState({ taskPullRequests: {} }));
});

describe("SidebarTaskRow pull requests", () => {
  it("merges a Factory task's PR into one chip and drops the separate glyph", async () => {
    mockFactory([
      { deliver: true, prNumber: 52, project: "demo", state: "delivered", taskId: "t1" },
    ]);
    const { container } = renderRow({ ...base, tags: ["runner"] });
    pushPullRequest(pullRequest({ checks: "failing", failedChecks: [] }));

    const chip = await screen.findByText("PR #52");
    expect(chip.closest("[data-factory-pr='open']")).not.toBeNull();
    expect(container.querySelector("[data-task-pr-checks='failing']")).not.toBeNull();
    // One indicator only: no separate glyph.
    expect(container.querySelector("[data-task-pr]")).toBeNull();
  });

  it("opens the pull request when the chip is clicked, without opening the task", async () => {
    mockFactory([
      { deliver: true, prNumber: 52, project: "demo", state: "delivered", taskId: "t1" },
    ]);
    const user = userEvent.setup();
    const onOpen = vi.fn<(id: string) => void>();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <SidebarTaskRow
            task={{ ...base, tags: ["runner"] }}
            state="idle"
            depth={0}
            ancestorLines={[]}
            isLast
            activeLane={null}
            active={false}
            childCount={0}
            expanded={false}
            nowSec={0}
            onOpen={onOpen}
            onToggle={vi.fn<(id: string) => void>()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    pushPullRequest(pullRequest());

    await user.click(await screen.findByText("PR #52"));
    expect(openExternalLink).toHaveBeenCalledWith("https://github.com/acme/widgets/pull/52");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps the glyph for a plain worktree task", () => {
    const { container } = renderRow({ ...base, tags: [], worktree: "/repo/.warpforge/wt/t1" });
    pushPullRequest(pullRequest());

    expect(container.querySelector("[data-task-pr='open']")).not.toBeNull();
    expect(container.querySelector("[data-factory-pr]")).toBeNull();
  });
});

describe("SidebarTaskRow group glyphs", () => {
  it("lets a Factory pipeline's stage chip stand in for the workflow glyph", () => {
    mockFactory([{ deliver: true, project: "demo", state: "running", taskId: "t1" }]);
    const { container } = renderRow(
      {
        ...base,
        tags: ["runner"],
        workflowRun: {
          maxRounds: 3,
          round: 1,
          stage: "implement",
          workflowId: "w",
          workflowName: "W",
        },
      },
      2,
    );

    expect(screen.queryByTitle("Factory pipeline · 2 stages")).toBeNull();
    expect(container.querySelector(".lucide-workflow")).toBeNull();
    expect(container.querySelector(".lucide-users")).toBeNull();
  });

  it("draws no extra glyph for an orchestrator task; its child count says it", () => {
    const { container } = renderRow({ ...base, tags: ["orchestrator-chat"] });
    expect(screen.queryByTitle("Orchestrator lead")).toBeNull();
    expect(container.querySelector(".lucide-users")).toBeNull();
    expect(container.querySelector(".lucide-workflow")).toBeNull();
  });
});

describe("SidebarTaskRow selection", () => {
  const row = (container: HTMLElement) =>
    container.querySelector<HTMLElement>(`[data-task-row="${base.id}"]`);

  it("fills the open row so it reads as selected", () => {
    const { container } = renderRow(base, 0, { active: true });
    expect(row(container)?.className).toContain("bg-accent");
  });

  it("leaves a running row unfilled when it is not open", () => {
    const { container } = renderRow(base, 0, { state: "working" });
    expect(row(container)?.className).not.toMatch(/(^|\s)bg-/);
  });
});

describe("SidebarTaskRow for a Smith's task", () => {
  it("shows the Smith's avatar in the agent slot, the harness in its tooltip", () => {
    useSmithsStore.getState().upsert(smithFixture({ name: "Ada" }));
    const { container } = renderRow({ ...base, agent: "claude", smithId: "sm_1" });
    const meta = container.querySelector('[data-lane="meta"]')!;
    expect(meta.querySelector('[title="Ada · Claude Code"] [role="img"]')).toBeTruthy();
    expect(meta.querySelector("img")).toBeNull();
  });

  it("keeps the agent logo for a task no Smith runs", () => {
    const { container } = renderRow({ ...base, smithId: null });
    expect(container.querySelector('[data-lane="meta"] [title^="Ada"]')).toBeNull();
  });
});

describe("SidebarTaskRow live activity", () => {
  const setSnapshot = (patch: Partial<Snapshot>) =>
    act(() =>
      (daemon as unknown as { setState: (patch: { snapshot: Snapshot }) => void }).setState({
        snapshot: { ...EMPTY_SNAPSHOT, ...patch },
      }),
    );

  afterEach(() => setSnapshot({}));

  const terminal = (taskId: string | null): TerminalInfo => ({
    cols: 80,
    command: "/bin/zsh",
    id: `term-${taskId}`,
    project: "demo",
    rows: 24,
    startedAt: 1,
    taskId,
  });

  it("marks a row whose task has an open terminal and lists it in the title", () => {
    setSnapshot({ terminals: [terminal("t1")] });
    const { container } = renderRow(base);

    const glyph = container.querySelector("[data-live-activity]");
    expect(glyph).toHaveAttribute("data-live-activity", "running");
    expect(glyph).toHaveAttribute("title", "Terminal zsh · running");
  });

  it("leaves project services and other tasks' terminals to their own rows", () => {
    setSnapshot({
      services: [
        {
          allocatedPort: 4000,
          command: "bun dev",
          logSeq: 0,
          name: "web",
          originalPort: 3000,
          project: "demo",
          status: "failed",
        },
      ],
      terminals: [terminal("t2"), terminal(null)],
    });
    const { container } = renderRow(base);

    expect(container.querySelector("[data-live-activity]")).toBeNull();
  });
});

it("places the PR control outside the task row button", () => {
  renderRow(base);
  pushPullRequest(pullRequest());
  const taskButton = screen.getByRole("button", { name: "Open task: Do the thing" });
  const prButton = screen.getByRole("button", { name: /PR #52/ });
  expect(taskButton).not.toContainElement(prButton);
  expect(prButton.tagName).toBe("BUTTON");
});

describe("SidebarTaskRow context menu", () => {
  it("shows the shared task actions on right-click", async () => {
    useTabs.setState({ open: [], closed: [], pinned: [], renaming: null });
    renderRow(base);

    fireEvent.contextMenu(screen.getByText("Do the thing"), { clientX: 10, clientY: 10 });

    const labels = (await screen.findAllByRole("menuitem")).map(
      (item) => item.textContent?.trim() ?? "",
    );
    expect(labels).toEqual(["Pin to rail", "Rename", "Regenerate title", "Archive", "Delete"]);
    expect(screen.queryByRole("menuitem", { name: "Reveal in sidebar" })).not.toBeInTheDocument();
  });

  it("has no separate actions button beside the right-click menu", () => {
    renderRow(base);
    expect(screen.queryByRole("button", { name: /Task actions/ })).not.toBeInTheDocument();
  });
});
