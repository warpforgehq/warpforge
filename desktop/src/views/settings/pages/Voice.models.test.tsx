import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_DICTATION_MODEL,
  dictation,
  type DictationModel,
  LANGUAGE_DETECTOR_MODEL,
} from "@/lib/dictation";
import { useVoice } from "@/store/voice";

import VoicePage from "./Voice";

function model(id: string, role: DictationModel["role"], label = id): DictationModel {
  return { id, label, description: "", role, sizeBytes: 1, installed: false, isDefault: false };
}

const catalog = [
  model(DEFAULT_DICTATION_MODEL, "asr", "Parakeet Ultra"),
  model("whisper-small", "asr", "Whisper Small"),
  model(LANGUAGE_DETECTOR_MODEL, "langid", "VoxLingua107 Language ID"),
  model("silero-vad-v6.2", "vad", "Silero VAD v6.2"),
];

describe("Voice model notices", () => {
  beforeEach(() => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.spyOn(dictation, "models").mockResolvedValue(catalog);
    vi.spyOn(dictation, "devices").mockResolvedValue([]);
    vi.spyOn(dictation, "isCpu").mockResolvedValue(false);
    vi.spyOn(dictation, "onProgress").mockResolvedValue(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useVoice.setState({ legacyModel: false, language: "auto" });
  });

  function renderPage() {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <VoicePage />
      </QueryClientProvider>,
    );
  }

  it("lists only speech models", async () => {
    renderPage();
    expect(await screen.findByText("Whisper Small")).toBeInTheDocument();
    expect(screen.queryByText("Silero VAD v6.2")).not.toBeInTheDocument();
  });

  it("offers the new default after a Whisper model was migrated", async () => {
    useVoice.setState({ legacyModel: true });
    const download = vi.spyOn(dictation, "download").mockResolvedValue(undefined);
    renderPage();
    const notice = await screen.findByText("New default: Parakeet Ultra");
    const row = notice.closest("[id='new-default-model']") as HTMLElement;
    await userEvent.setup().click(within(row).getByRole("button", { name: "Download" }));
    expect(download).toHaveBeenCalledWith(DEFAULT_DICTATION_MODEL);
  });

  it("offers the language detector only for Auto-detect", async () => {
    const download = vi.spyOn(dictation, "download").mockResolvedValue(undefined);
    renderPage();
    const notice = await screen.findByText("Language detection");
    const row = notice.closest("[id='language-detector']") as HTMLElement;
    await userEvent.setup().click(within(row).getByRole("button", { name: "Download" }));
    expect(download).toHaveBeenCalledWith(LANGUAGE_DETECTOR_MODEL);
    useVoice.setState({ language: "uk" });
    expect(await screen.findByText("Whisper Small")).toBeInTheDocument();
    expect(screen.queryByText("Language detection")).not.toBeInTheDocument();
    expect(screen.queryByText(/New default/)).not.toBeInTheDocument();
  });
});
