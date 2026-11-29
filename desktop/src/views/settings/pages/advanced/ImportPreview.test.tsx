import { open } from "@tauri-apps/plugin-dialog";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { PendingImport } from "@/lib/settingsBundle/session";
import { SETTINGS_BUNDLE_KIND } from "@/lib/settingsBundle/types";

import { ImportPreview } from "./ImportPreview";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<() => Promise<string | null>>() }));

const pending: PendingImport = {
  bundle: {
    kind: SETTINGS_BUNDLE_KIND,
    schemaVersion: 1,
    exportedAt: "",
    desktop: {},
    agents: [],
    projects: [
      { name: "api", path: "/old/api" },
      { name: "infra", path: "/old/infra" },
    ],
    spaces: [],
    automations: [],
    smiths: [],
  },
  local: { desktop: {}, agents: [], projects: [], spaces: [], automations: [], smiths: [] },
  existing: new Set(["/old/api"]),
};

describe("ImportPreview", () => {
  it("lets a project whose folder is missing point at another folder", async () => {
    vi.mocked(open).mockResolvedValue("/new/infra");
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ImportPreview pending={pending} onClose={vi.fn<() => void>()} />);

    expect(screen.getByText("Skipped. It was at /old/infra")).toBeTruthy();
    const projects = screen.getByRole("heading", { name: "Projects" }).parentElement!;
    expect(within(projects).getAllByText("Skip")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Choose folder…" }));

    expect(within(projects).getAllByText("Add")).toHaveLength(2);
    expect(within(projects).getByText("/new/infra")).toBeTruthy();
  });
});
