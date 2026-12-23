import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkflowMeta } from "../protocol";
import { WorkflowPicker } from "./WorkflowPicker";

const onSelect = vi.fn<(id: string | null) => void>();
const onEject = vi.fn<(id: string) => void>();

const workflows: WorkflowMeta[] = [
  {
    description: "Implement, then loop reviews and fixes.",
    id: "review-loop",
    maxRounds: 2,
    name: "Review loop",
    source: "builtin",
    stages: ["implement", "review×2", "fix"],
    valid: true,
  },
  {
    error: "`name` is required",
    id: "broken",
    name: "broken",
    source: "project",
    valid: false,
  },
];

function renderPicker() {
  return render(
    <WorkflowPicker workflows={workflows} selected={null} onSelect={onSelect} onEject={onEject} />,
  );
}

describe("WorkflowPicker", () => {
  beforeEach(() => vi.clearAllMocks());

  it("selects a workflow from the menu", async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.click(screen.getByRole("button", { name: "Pick a pipeline" }));
    await user.click(screen.getByRole("menuitem", { name: /implement → review×2 → fix/ }));
    expect(onSelect).toHaveBeenCalledWith("review-loop");
  });

  it("lists an invalid workflow with its error but does not select it", async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.click(screen.getByRole("button", { name: "Pick a pipeline" }));
    const broken = screen.getByRole("menuitem", { name: /`name` is required/ });
    expect(broken).toHaveAttribute("aria-disabled", "true");
    await user.click(broken);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("copies a built-in into the project without selecting it", async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.click(screen.getByRole("button", { name: "Pick a pipeline" }));
    await user.click(screen.getByRole("button", { name: /save review loop into this project/i }));
    expect(onEject).toHaveBeenCalledWith("review-loop");
    expect(onSelect).not.toHaveBeenCalled();
  });
});
