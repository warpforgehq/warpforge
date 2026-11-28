import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdaterState } from "@/lib/updater";
import { useUi } from "@/store/ui";
import { useWhatsNew } from "@/store/whatsNew";

import { UpdateBanner } from "./UpdateBanner";
import { WhatsNewDialog } from "./WhatsNewDialog";

let state: UpdaterState = { currentVersion: "0.34.0", status: "idle" };
const openExternalLink = vi.fn<(url: string) => Promise<void>>(async () => {});

vi.mock("@/lib/updater", () => ({
  updater: {
    getState: () => state,
    subscribe: () => () => {},
  },
}));
vi.mock("@/lib/externalLinks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/externalLinks")>()),
  openExternalLink: (url: string) => openExternalLink(url),
}));

const NOTES = "## 0.34.0\n\n### Minor Changes\n\n- abc1234: **Faster tabs.** Switch instantly.";

beforeEach(() => {
  openExternalLink.mockClear();
  state = { currentVersion: "0.34.0", status: "idle" };
  useWhatsNew.setState({ release: null });
  useUi.setState({ lastSeenReleaseVersion: null, pendingRelease: null });
});

describe("WhatsNewDialog", () => {
  it("opens from the update banner with the incoming notes", () => {
    state = { currentVersion: "0.33.1", nextVersion: "0.34.0", notes: NOTES, status: "ready" };
    render(
      <>
        <UpdateBanner />
        <WhatsNewDialog />
      </>,
    );

    fireEvent.click(screen.getByText("What's new"));

    expect(screen.getByText("What's new in 0.34.0")).toBeInTheDocument();
    expect(screen.getByText("New")).toBeInTheDocument();
    expect(screen.getByText("Faster tabs.").tagName).toBe("STRONG");
    expect(screen.queryByText(/abc1234/)).not.toBeInTheDocument();
  });

  it("shows once after restarting into the new version", () => {
    useUi.setState({ pendingRelease: { version: "0.34.0", notes: NOTES } });
    const first = render(<WhatsNewDialog />);

    expect(screen.getByText("What's new in 0.34.0")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Got it"));
    expect(screen.queryByText("What's new in 0.34.0")).not.toBeInTheDocument();
    expect(useUi.getState().lastSeenReleaseVersion).toBe("0.34.0");
    first.unmount();

    render(<WhatsNewDialog />);
    expect(screen.queryByText("What's new in 0.34.0")).not.toBeInTheDocument();
  });

  it("stays closed when the saved notes belong to another version", () => {
    useUi.setState({ pendingRelease: { version: "0.35.0", notes: NOTES } });
    render(<WhatsNewDialog />);
    expect(screen.queryByText(/What's new in/)).not.toBeInTheDocument();
  });

  it("links to the release page when there are no notes", () => {
    render(<WhatsNewDialog />);
    act(() => useWhatsNew.getState().show({ version: "0.34.0", notes: "" }));

    fireEvent.click(screen.getByText("View release on GitHub"));

    expect(openExternalLink).toHaveBeenCalledWith(
      "https://github.com/warpforgehq/warpforge/releases/tag/v0.34.0",
    );
  });
});
