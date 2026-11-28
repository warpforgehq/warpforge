import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dictation } from "@/lib/dictation";

import { Composer } from "./Composer";

function shortcut() {
  fireEvent.keyDown(window, { code: "KeyD", metaKey: true, shiftKey: true });
}

describe("composer dictation shortcut", () => {
  beforeEach(() => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.spyOn(dictation, "models").mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("targets the focused composer even when a second composer mounted later", async () => {
    render(
      <>
        <Composer placeholder="First composer" voice={{}} onSend={() => {}} />
        <Composer placeholder="Second composer" voice={{}} onSend={() => {}} />
      </>,
    );
    screen.getByPlaceholderText("First composer").focus();
    shortcut();

    const download = await screen.findByRole("button", { name: /download/i });
    expect(download.closest("div.relative")).toContainElement(
      screen.getByPlaceholderText("First composer"),
    );
    expect(dictation.models).toHaveBeenCalledTimes(1);
  });

  it("targets a topmost modal composer ahead of the background composer", async () => {
    render(
      <>
        <div role="dialog" aria-modal="true" aria-label="Task dialog">
          <Composer voice={{}} onSend={() => {}} />
        </div>
        <Composer voice={{}} onSend={() => {}} />
      </>,
    );
    shortcut();

    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: /download/i })).toBeInTheDocument();
    expect(dictation.models).toHaveBeenCalledTimes(1);
  });

  it("leaves other modal inputs alone", () => {
    render(
      <>
        <Composer voice={{}} onSend={() => {}} />
        <div role="dialog" aria-modal="true" aria-label="Settings">
          <input aria-label="Find a setting" />
        </div>
      </>,
    );
    screen.getByRole("textbox", { name: "Find a setting" }).focus();
    shortcut();
    expect(dictation.models).not.toHaveBeenCalled();
  });
});
