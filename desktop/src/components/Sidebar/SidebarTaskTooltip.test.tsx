import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { TaskInfo } from "@/protocol";

import { SidebarTaskTooltipBody } from "./SidebarTaskTooltip";

function task(tag: string): TaskInfo {
  return {
    agent: "claude",
    blockedReason: null,
    createdAt: 1,
    filesChanged: 0,
    id: "a",
    project: "acme",
    prompt: "Plan it",
    status: "running",
    tags: [tag],
    title: "",
    updatedAt: 1,
  };
}

describe("SidebarTaskTooltipBody", () => {
  it.each(["lead", "orchestrator-chat"])("adds no role line to a childless %s task", (tag) => {
    render(<SidebarTaskTooltipBody task={task(tag)} state="working" childCount={0} nowSec={2} />);

    expect(screen.getByText("Plan it")).toBeInTheDocument();
    expect(screen.queryByText(/orchestrator|workers|lead/i)).toBeNull();
  });

  it("names the lead of a task with children", () => {
    render(
      <SidebarTaskTooltipBody task={task("lead")} state="working" childCount={1} nowSec={2} />,
    );

    expect(screen.getByText("1 subtask · Lead")).toBeInTheDocument();
  });
});
