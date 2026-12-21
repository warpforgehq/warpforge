import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { AgentConfig, WorkflowMeta } from "../protocol";
import { RunPreview } from "./RunPreview";

const agents: AgentConfig[] = [
  { acpCommand: "claude", displayName: "Claude Code", enabled: true, id: "claude", models: [] },
  { acpCommand: "codex", displayName: "Codex", enabled: true, id: "codex", models: [] },
];

const workflow: WorkflowMeta = {
  id: "default",
  maxRounds: 3,
  name: "Review loop",
  source: "builtin",
  stages: ["plan", "implement", "review×2", "fix"],
  valid: true,
};

describe("RunPreview", () => {
  it("draws the workflow's real stages, reviewer count and round limit", () => {
    render(<RunPreview agent="claude" agents={agents} mode="factory" workflow={workflow} />);

    expect(screen.getByText("Plan")).toBeInTheDocument();
    expect(screen.getByText("Implement")).toBeInTheDocument();
    expect(screen.getByText("Review")).toBeInTheDocument();
    expect(screen.getByText("Fix")).toBeInTheDocument();
    expect(screen.getByText("2 reviewers in parallel")).toBeInTheDocument();
    expect(screen.getByText("×3")).toBeInTheDocument();
  });

  it("omits a stage the template does not run", () => {
    render(
      <RunPreview
        agent="claude"
        agents={agents}
        mode="factory"
        workflow={{ ...workflow, stages: ["implement", "review", "fix"] }}
      />,
    );

    expect(screen.queryByText("Plan")).not.toBeInTheDocument();
    expect(screen.getByText("checks the diff")).toBeInTheDocument();
  });

  it("draws the verify stage, a pinned stage agent and the draft PR when it opens one", () => {
    const { container } = render(
      <RunPreview
        agent="claude"
        agents={agents}
        mode="factory"
        deliver
        workflow={{
          ...workflow,
          stageAgents: [null, "codex", null],
          stages: ["implement", "verify", "review", "fix"],
        }}
      />,
    );

    expect(screen.getByText("Verify in browser")).toBeInTheDocument();
    expect(screen.getByText("Draft PR")).toBeInTheDocument();
    expect(screen.getByText(/opens a draft PR/)).toBeInTheDocument();
    const logos = new Set([...container.querySelectorAll("img")].map((img) => img.src));
    expect(logos.size).toBeGreaterThan(1);
  });

  it("shows the picked harness in an agent run that delegates only when it helps", () => {
    render(<RunPreview agent="codex" agents={agents} mode="agent" workflow={null} />);

    expect(screen.getByText("Codex")).toBeInTheDocument();
    expect(screen.getByText("Changes to review")).toBeInTheDocument();
    expect(screen.getByText(/delegates or starts a review workflow only when/)).toBeInTheDocument();
  });
});
