import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { daemon } from "../daemon";
import type { TaskInfo, WorkflowRunInfo } from "../protocol";
import { ChildRunsDock, childRunsOf } from "./ChildRunsDock";

const lead: TaskInfo = {
  agent: "claude",
  blockedReason: null,
  createdAt: 1,
  filesChanged: 0,
  id: "t_lead",
  project: "warpforge",
  prompt: "talk",
  status: "waiting",
  tags: ["lead"],
  title: "Conversation",
  updatedAt: 1,
};

function child(id: string, run: Partial<WorkflowRunInfo> | null, extra: Partial<TaskInfo> = {}) {
  return {
    ...lead,
    id,
    parentTaskId: "t_lead",
    tags: [],
    title: id,
    workflowRun: run
      ? { maxRounds: 3, round: 1, stage: "review", workflowId: "wf", workflowName: "Loop", ...run }
      : null,
    ...extra,
  } satisfies TaskInfo;
}

function renderDock(tasks: TaskInfo[], onOpenTask = vi.fn<(id: string) => void>()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChildRunsDock runs={childRunsOf([lead, ...tasks], lead.id)} onOpenTask={onOpenTask} />
    </QueryClientProvider>,
  );
  return onOpenTask;
}

afterEach(() => vi.restoreAllMocks());

describe("ChildRunsDock", () => {
  it("shows the runs this conversation started with their stages, not its plain sub-agents", async () => {
    const onOpenTask = renderDock([
      child("t_run", null, {
        orchestrationGraph: {
          goal: "Loop",
          id: "t_run",
          nodes: [
            {
              agent: "claude",
              id: "implement",
              kind: "implement",
              status: "complete",
              taskId: "t_i",
            },
            { agent: "codex", id: "review", kind: "review", status: "running", taskId: "t_r" },
          ],
        },
        workflowRun: {
          maxRounds: 3,
          round: 1,
          stage: "review",
          workflowId: "wf",
          workflowName: "Loop",
        },
      }),
      child("t_worker", null),
    ]);

    expect(screen.getByText("t_run")).toBeInTheDocument();
    expect(screen.queryByText("t_worker")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /review · Codex · running/ }));
    expect(onOpenTask).toHaveBeenCalledWith("t_r");
  });

  it("answers a stage's question from the conversation", async () => {
    const reply = vi.spyOn(daemon, "workflowReply").mockResolvedValue(undefined);
    renderDock([
      child("t_ask", {
        stage: "implement",
        waiting: { barrierId: "b_1", kind: "question", question: "Keep the fallback?" },
      }),
    ]);

    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: /Keep the fallback/ }), "Yes");
    await user.click(screen.getByRole("button", { name: "Answer" }));
    expect(reply).toHaveBeenCalledWith("t_ask", "Yes", "b_1");
  });

  it("folds finished runs into one summary and keeps their tasks reachable", async () => {
    const user = userEvent.setup();
    const onOpenTask = renderDock([
      child("t_done", { stage: "done" }),
      child("t_done2", { stage: "done" }),
      child("t_stopped", { stage: "failed" }, { status: "interrupted" }),
    ]);

    const toggle = screen.getByRole("button", {
      name: /3 runs · 2 done · 1 stopped/,
      expanded: false,
    });
    expect(screen.queryByRole("button", { name: /t_done/ })).not.toBeInTheDocument();
    await user.tab();
    expect(toggle).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: /t_done · done/ }));
    expect(onOpenTask).toHaveBeenCalledWith("t_done");
  });

  it("keeps a draft while folded and reveals new questions and review decisions", async () => {
    const user = userEvent.setup();
    const client = new QueryClient();
    const dock = (waiting?: WorkflowRunInfo["waiting"]) => (
      <QueryClientProvider client={client}>
        <ChildRunsDock
          runs={[child("t_ask", { waiting })]}
          onOpenTask={vi.fn<(id: string) => void>()}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(dock());
    const toggle = screen.getByRole("button", { name: /1 run · active/, expanded: true });
    await user.click(toggle);
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!);
    expect(panel).toHaveAttribute("inert");
    expect(screen.queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();

    const question = { barrierId: "q", kind: "question", question: "Which branch?" } as const;
    rerender(dock(question));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.type(screen.getByRole("textbox"), "main");
    await user.click(toggle);
    rerender(dock({ ...question }));
    expect(toggle).toHaveTextContent("needs input");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByRole("textbox")).toHaveValue("main");
    await user.click(toggle);
    rerender(dock({ barrierId: "limit", kind: "limit" }));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toHaveAttribute("inert");
  });

  it("folds automatically when work ends and resets a manual choice in another chat", async () => {
    const user = userEvent.setup();
    const dock = (run: TaskInfo) => (
      <ChildRunsDock runs={[run]} onOpenTask={vi.fn<(id: string) => void>()} />
    );
    const { rerender } = render(dock(child("run", {})));
    rerender(dock(child("run", { stage: "failed" })));
    const toggle = screen.getByRole("button", { name: /1 run · failed/, expanded: false });
    await user.click(toggle);
    rerender(dock(child("run", { stage: "failed" })));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    rerender(dock(child("other", { stage: "done" }, { parentTaskId: "other-chat" })));
    expect(screen.getByRole("button", { name: /1 run · done/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});
