import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { daemon } from "@/daemon";
import type { FileDiff, TaskDiff, WorkspaceFolderInfo } from "@/protocol";

import { ChangesRail } from "./ChangesRail";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 28,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 28 })),
    scrollToIndex: vi.fn<(...args: unknown[]) => void>(),
  }),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn<() => void>(), {
    error: vi.fn<() => void>(),
    success: vi.fn<() => void>(),
  }),
}));

function file(path: string): FileDiff {
  const hunk = { lines: ["+x"], newLines: 1, newStart: 1, oldLines: 0, oldStart: 0 };
  return { hunks: [{ ...hunk, resolution: null }], oldPath: null, path, status: "modified" };
}

const INFRA = "/work/infra";
const DOCS = "/work/docs";
const folders: WorkspaceFolderInfo[] = [
  { git: true, name: "infra", path: INFRA },
  { git: true, name: "docs", path: DOCS },
  { git: false, name: "notes", path: "/work/notes" },
];

function diff(files: FileDiff[], branch: string): TaskDiff {
  return {
    branch,
    files,
    ignored: [],
    ignoredAvailable: true,
    ignoredTruncated: false,
    taskId: "task-1",
    untrackedAvailable: true,
    untrackedPaths: [],
  };
}

const baseProps = {
  branch: "feat/api",
  files: [file("src/api.ts")],
  onCommitted: vi.fn<() => void>(),
  onRefresh: vi.fn<() => void>(),
  onSelect: vi.fn<(path: string) => void>(),
  project: "warpforge",
  selected: null,
  taskId: "task-1",
  untrackedAvailable: true,
  untrackedPaths: [] as string[],
};

let request: ReturnType<typeof vi.spyOn>;
let commitFailure: Error | null = null;

function renderRail(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

async function renderWithSiblings() {
  renderRail(<ChangesRail {...baseProps} workspaceFolders={folders} />);
  await screen.findByText("main");
}

const commitCalls = () => request.mock.calls.filter((call: unknown[]) => call[0] === "git.commit");

describe("ChangesRail grouped by repository", () => {
  beforeEach(() => {
    commitFailure = null;
    request = vi.spyOn(daemon, "request").mockImplementation((method: string, params: unknown) => {
      const repo = (params as { repo?: string } | undefined)?.repo;
      if (method === "git.roots") return Promise.resolve({ roots: [] });
      if (method === "diff.get") {
        return Promise.resolve(
          repo === INFRA ? diff([file("helm/values.yaml")], "main") : diff([], "trunk"),
        );
      }
      if (method === "git.commit" && repo === INFRA && commitFailure) {
        return Promise.reject(commitFailure);
      }
      return Promise.resolve(null);
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("shows a task without siblings as one tree with no repository rows", () => {
    renderRail(<ChangesRail {...baseProps} workspaceFolders={[]} />);
    expect(screen.getByRole("checkbox", { name: "Stage src/api.ts" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Stage warpforge" })).not.toBeInTheDocument();
    expect(screen.queryByText(/without changes/)).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalledWith("diff.get", expect.anything());
  });

  it("opens the commit box by default", () => {
    renderRail(<ChangesRail {...baseProps} />);
    expect(screen.getByPlaceholderText("Commit message")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Commit 1 file$/ })).toBeInTheDocument();
  });

  it("puts each changed repository under its own row and folds the clean ones", async () => {
    await renderWithSiblings();

    expect(screen.getByRole("checkbox", { name: "Stage warpforge" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Stage infra" })).toBeInTheDocument();
    expect(screen.getByText("feat/api")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Shared checkout/)).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Stage helm/values.yaml" })).toBeChecked();
    expect(screen.getByTitle("helm/values.yaml, modified")).toBeInTheDocument();

    const fold = screen.getByRole("button", { name: "1 repo without changes" });
    expect(screen.queryByText("docs")).not.toBeInTheDocument();
    fireEvent.click(fold);
    expect(screen.getByText("docs")).toBeInTheDocument();
    expect(screen.getByText("trunk")).toBeInTheDocument();
    expect(screen.queryByText("notes")).not.toBeInTheDocument();
  });

  it("commits once per repository, the task's own first", async () => {
    await renderWithSiblings();
    fireEvent.change(screen.getByPlaceholderText("Commit message"), {
      target: { value: "feat: api and values" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Commit 2 files · 2 repos" }));

    await waitFor(() => expect(commitCalls()).toHaveLength(2));
    const message = "feat: api and values";
    expect(commitCalls()[0][1]).toEqual({ amend: false, files: null, message, task_id: "task-1" });
    expect(commitCalls()[1][1]).toEqual({
      amend: false,
      files: null,
      message,
      repo: INFRA,
      task_id: "task-1",
    });
    expect(toast.success).toHaveBeenCalledWith("Committed in warpforge, infra");
  });

  it("reports a partial commit and keeps the failed repository's files checked", async () => {
    commitFailure = new Error("pre-commit hook\nyaml lint failed");
    await renderWithSiblings();
    fireEvent.change(screen.getByPlaceholderText("Commit message"), {
      target: { value: "feat: both" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Commit 2 files · 2 repos" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Committed in warpforge; failed in infra: yaml lint failed",
        expect.anything(),
      ),
    );
    expect(screen.getByRole("checkbox", { name: "Stage helm/values.yaml" })).toBeChecked();
    expect(screen.getByPlaceholderText("Commit message")).toHaveValue("feat: both");
  });

  it("offers amend only while the checked files are in one repository", async () => {
    await renderWithSiblings();
    const amend = screen.getByRole("checkbox", { name: "amend" });
    expect(amend).toBeDisabled();
    expect(amend.closest("label")).toHaveAttribute(
      "title",
      "Amend works on one repository at a time",
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "Stage infra" }));
    expect(screen.getByRole("checkbox", { name: "amend" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Commit 1 file" })).toBeInTheDocument();
  });
});
