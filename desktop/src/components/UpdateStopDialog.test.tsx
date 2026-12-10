import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdaterState } from "@/lib/updater";

import { UpdateStopDialog } from "./UpdateStopDialog";

let state: UpdaterState = { currentVersion: "0.6.7", status: "ready" };
const cancelInstall = vi.fn<() => void>();
const confirmStopAndInstall = vi.fn<() => Promise<void>>(async () => {});

vi.mock("@/lib/updater", () => ({
  updater: {
    cancelInstall: () => cancelInstall(),
    confirmStopAndInstall: () => confirmStopAndInstall(),
    getState: () => state,
    subscribe: () => () => {},
  },
}));

beforeEach(() => {
  cancelInstall.mockClear();
  confirmStopAndInstall.mockClear();
});

describe("UpdateStopDialog", () => {
  it("stays closed while nothing needs confirming", () => {
    state = { currentVersion: "0.6.7", status: "ready" };
    render(<UpdateStopDialog />);
    expect(screen.queryByText("Stop everything and update?")).not.toBeInTheDocument();
  });

  it("lists what the update stops and confirms on click", () => {
    state = {
      blockers: ["1 agent task(s) are active", "2 service(s) are running"],
      currentVersion: "0.6.7",
      status: "ready",
    };
    render(<UpdateStopDialog />);
    expect(
      screen.getByText(
        "Updating restarts Warpforge and stops 1 agent task(s) are active, 2 service(s) are running.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("Stop everything and update"));
    expect(confirmStopAndInstall).toHaveBeenCalledOnce();
  });

  it("cancels without stopping anything", () => {
    state = {
      blockers: ["1 terminal session(s) are active"],
      currentVersion: "0.6.7",
      status: "ready",
    };
    render(<UpdateStopDialog />);
    fireEvent.click(screen.getByText("Cancel"));
    expect(cancelInstall).toHaveBeenCalledOnce();
    expect(confirmStopAndInstall).not.toHaveBeenCalled();
  });
});
