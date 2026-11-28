import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dictation } from "@/lib/dictation";
import { useVoice } from "@/store/voice";

import VoicePage from "./Voice";

describe("Voice recording diagnostics", () => {
  beforeEach(() => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    useVoice.setState({ keepRecording: false });
    vi.spyOn(dictation, "models").mockResolvedValue([]);
    vi.spyOn(dictation, "devices").mockResolvedValue([]);
    vi.spyOn(dictation, "isCpu").mockResolvedValue(false);
    vi.spyOn(dictation, "onProgress").mockResolvedValue(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useVoice.setState({ keepRecording: false });
  });

  function renderPage() {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <VoicePage />
      </QueryClientProvider>,
    );
  }

  it("keeps recording opt-in and reveals the last saved WAV", async () => {
    const reveal = vi.spyOn(dictation, "showRecording").mockResolvedValue(undefined);
    renderPage();
    const keep = screen.getByRole("switch", { name: "Keep the last recording" });
    expect(keep).not.toBeChecked();
    const user = userEvent.setup();
    await user.click(keep);
    expect(useVoice.getState().keepRecording).toBe(true);
    expect(keep).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Show in Finder" }));
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("explains when there is no saved recording", async () => {
    vi.spyOn(dictation, "showRecording").mockRejectedValue(new Error("No recording saved yet."));
    const error = vi.spyOn(toast, "error");
    renderPage();
    await userEvent.setup().click(screen.getByRole("button", { name: "Show in Finder" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith("No recording saved yet."));
  });
});
