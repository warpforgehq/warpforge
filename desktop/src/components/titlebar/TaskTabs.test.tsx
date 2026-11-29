import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { daemon } from "@/daemon";
import type { Snapshot, TaskInfo } from "@/protocol";
import { usePins } from "@/store/pins";
import { useTabs } from "@/store/tabs";

import { TaskMenu } from "../TaskMenu";
import { TaskTabs } from "./TaskTabs";

function task(id: string, title: string, overrides: Partial<TaskInfo> = {}): TaskInfo {
  return {
    id,
    title,
    prompt: title,
    project: "warpforge",
    agent: "claude",
    status: "waiting",
    tags: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  } as unknown as TaskInfo;
}

const snapshot = {
  tasks: [task("a", "Alpha"), task("b", "Beta"), task("c", "Gamma")],
} as unknown as Snapshot;

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderBar(
  openTaskId: string | null,
  handlers = {
    open: vi.fn<(id: string) => void>(),
    closeActive: vi.fn<(id: string | null) => void>(),
  },
  board: Snapshot = snapshot,
) {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TaskTabs
        snapshot={board}
        openTaskId={openTaskId}
        onOpenTask={handlers.open}
        onCloseActive={handlers.closeActive}
      />
    </QueryClientProvider>,
  );
  return { ...view, handlers };
}

function openTabMenu(name: RegExp) {
  fireEvent.contextMenu(screen.getByRole("tab", { name }), { clientX: 10, clientY: 10 });
}

beforeEach(() => {
  useTabs.setState({ open: [], closed: [], pinned: [], renaming: null });
  usePins.setState({ pins: [] });
});

function menuLabels(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent?.trim() ?? "");
}

describe("title bar tabs", () => {
  it("gives the task on screen a tab and keeps the others", () => {
    useTabs.setState({ open: ["a", "c"] });
    renderBar("b");
    const names = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(names).toEqual(["Alpha", "Gamma", "Beta"]);
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Beta");
  });

  it("closing the tab on screen hands over to its neighbour without touching the task", () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    const { handlers } = renderBar("b");
    fireEvent.click(screen.getByRole("button", { name: "Close tab Beta" }));
    expect(handlers.closeActive).toHaveBeenCalledWith("c");
    expect(useTabs.getState().open).toEqual(["a", "c"]);
  });

  it("closes a background tab on middle click and opens one on click", () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    const { handlers } = renderBar("a");
    fireEvent(
      screen.getByRole("tab", { name: /Gamma/ }),
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(useTabs.getState().open).toEqual(["a", "b"]);
    expect(handlers.closeActive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: /Beta/ }));
    expect(handlers.open).toHaveBeenCalledWith("b");
    fireEvent.click(screen.getByRole("tab", { name: /Alpha/ }));
    expect(handlers.open).toHaveBeenCalledTimes(1);
  });

  it("renames a task from its tab on double-click", () => {
    const setTitle = vi.spyOn(daemon, "setTaskTitle").mockResolvedValue(undefined as never);
    useTabs.setState({ open: ["a"] });
    renderBar("a");
    fireEvent.doubleClick(screen.getByRole("tab", { name: /Alpha/ }));
    const input = screen.getByRole("textbox", { name: "Task title" });
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(setTitle).toHaveBeenCalledWith("a", "Renamed");
  });

  it("keeps the inline rename focused after the context menu closes", async () => {
    const setTitle = vi.spyOn(daemon, "setTaskTitle").mockResolvedValue(undefined as never);
    useTabs.setState({ open: ["a"] });
    renderBar("a");
    openTabMenu(/Alpha/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByRole("textbox", { name: "Task title" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(setTitle).toHaveBeenCalledWith("a", "Renamed");
  });

  it("drops tabs of tasks that left the board", () => {
    useTabs.setState({ open: ["a", "gone"] });
    renderBar(null);
    expect(useTabs.getState().open).toEqual(["a"]);
  });

  it("closes other tabs", async () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    renderBar("b");
    openTabMenu(/Beta/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Close other tabs" }));
    expect(useTabs.getState().open).toEqual(["b"]);
    expect(useTabs.getState().closed).toEqual(["a", "c"]);
  });

  it("closes tabs to the left", async () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    renderBar("c");
    openTabMenu(/Gamma/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Close tabs to the left" }));
    expect(useTabs.getState().open).toEqual(["c"]);
  });

  it("closes tabs to the right", async () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    renderBar("a");
    openTabMenu(/Alpha/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Close tabs to the right" }));
    expect(useTabs.getState().open).toEqual(["a"]);
  });

  it("closes all tabs and leaves the last one's task", async () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    const { handlers } = renderBar("b");
    openTabMenu(/Beta/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Close all" }));
    expect(useTabs.getState().open).toEqual([]);
    expect(handlers.closeActive).toHaveBeenCalledWith(null);
  });

  it("closes finished tabs and keeps the working one", async () => {
    const board = {
      tasks: [
        task("a", "Alpha"),
        task("b", "Beta", { status: "running" }),
        task("c", "Gamma", { settledOverride: true }),
      ],
    } as unknown as Snapshot;
    useTabs.setState({ open: ["a", "b", "c"] });
    renderBar("b", undefined, board);
    openTabMenu(/Beta/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Close finished" }));
    expect(useTabs.getState().open).toEqual(["b"]);
    expect(useTabs.getState().closed).toEqual(["a", "c"]);
  });

  it("keeps pinned tabs through bulk closes", async () => {
    useTabs.setState({ open: ["a", "b", "c"], pinned: ["a"] });
    renderBar("b");
    openTabMenu(/Beta/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Close other tabs" }));
    expect(useTabs.getState().open).toEqual(["a", "b"]);
    openTabMenu(/Beta/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Close all" }));
    expect(useTabs.getState().open).toEqual(["a"]);
  });

  it("pins a tab from its menu and renders it compact", async () => {
    useTabs.setState({ open: ["a", "b"] });
    renderBar("b");
    openTabMenu(/Beta/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Pin tab" }));
    expect(useTabs.getState().pinned).toEqual(["b"]);
    expect(useTabs.getState().open).toEqual(["b", "a"]);
    expect(screen.getByRole("tab", { selected: true })).not.toHaveTextContent("Beta");
  });

  it("reopens a bulk-closed tab with ⌘⇧T", async () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    const { handlers } = renderBar("b");
    openTabMenu(/Beta/);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Close other tabs" }));
    fireEvent.keyDown(window, { key: "t", metaKey: true, shiftKey: true });
    expect(useTabs.getState().open).toEqual(["b", "a"]);
    expect(handlers.open).toHaveBeenCalledWith("a");
  });

  it("hides branch and worktree items when the task has neither", async () => {
    useTabs.setState({ open: ["a"] });
    renderBar("a");
    openTabMenu(/Alpha/);
    expect(await screen.findByRole("menuitem", { name: "Reveal in sidebar" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Copy branch name" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Open worktree in Finder" }),
    ).not.toBeInTheDocument();
  });

  it("renders the same task actions in the tab menu and the task actions menu", async () => {
    useTabs.setState({ open: ["a"] });
    const bar = renderBar("a");
    openTabMenu(/Alpha/);
    const contextLabels = menuLabels();
    const start = contextLabels.indexOf("Pin to rail");
    expect(start).toBeGreaterThan(-1);
    const contextSection = contextLabels.slice(start);
    bar.unmount();

    render(
      <QueryClientProvider client={queryClient}>
        <TaskMenu
          task={task("a", "Alpha")}
          pinned={false}
          onTogglePin={() => {}}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Task actions" }));
    expect(await screen.findAllByRole("menuitem")).not.toHaveLength(0);
    expect(menuLabels()).toEqual(contextSection);
  });

  it("renames a task tab from the task actions menu", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <TaskMenu
          task={task("a", "Alpha")}
          pinned={false}
          onTogglePin={() => {}}
          onClose={() => {}}
        />
        <TaskTabs
          snapshot={snapshot}
          openTaskId={null}
          onOpenTask={() => {}}
          onCloseActive={() => {}}
        />
      </QueryClientProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Task actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByRole("textbox", { name: "Task title" });
    expect(useTabs.getState().open).toEqual(["a"]);
    expect(input).toHaveFocus();
  });
});
