import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dictation, type DictationModel, LANGUAGE_DETECTOR_MODEL } from "@/lib/dictation";
import { useVoice } from "@/store/voice";
import { DICTATION_CATALOG } from "@/test/dictationCatalog";

import VoicePage from "./Voice";

function installed(id: string): DictationModel[] {
  return DICTATION_CATALOG.map((m) => (m.id === id ? { ...m, installed: true } : m));
}

function row(name: string): HTMLElement {
  return screen.getByText(name).closest("[data-model-row]") as HTMLElement;
}

describe("Voice speech models", () => {
  beforeEach(() => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.spyOn(dictation, "models").mockResolvedValue(DICTATION_CATALOG);
    vi.spyOn(dictation, "legacyModels").mockResolvedValue([]);
    vi.spyOn(dictation, "devices").mockResolvedValue([]);
    vi.spyOn(dictation, "isCpu").mockResolvedValue(false);
    vi.spyOn(dictation, "onProgress").mockResolvedValue(() => {});
    useVoice.setState({ languages: ["uk", "en"], language: "auto" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useVoice.setState({ legacyModel: false, language: "auto", languages: ["uk", "ru", "en"] });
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

  it("shows one grade chip per preferred language", async () => {
    renderPage();
    await screen.findByText("Parakeet Ultra");
    const parakeet = row("Parakeet Ultra");
    expect(
      within(parakeet).getByLabelText("Ukrainian: 5.7% word error rate: B+"),
    ).toBeInTheDocument();
    expect(
      within(parakeet).getByLabelText("English: 4.3% word error rate: A−"),
    ).toBeInTheDocument();
    expect(
      within(row("Whisper Small")).getByLabelText(/Ukrainian: 20.4% .*: D\+/),
    ).toBeInTheDocument();
  });

  it("combines grades past three languages when the table is narrow", async () => {
    useVoice.setState({ languages: ["uk", "en", "de", "ru"] });
    renderPage();
    await screen.findByText("Parakeet Ultra");
    const parakeet = row("Parakeet Ultra");
    expect(within(parakeet).getByLabelText(/^All your languages: /)).toBeInTheDocument();
    expect(within(parakeet).queryByLabelText(/^Ukrainian/)).not.toBeInTheDocument();
  });

  it("keeps a column per language up to five when the table is wide", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
    useVoice.setState({ languages: ["uk", "en", "de", "ru"] });
    renderPage();
    await screen.findByText("Parakeet Ultra");
    expect(within(row("Parakeet Ultra")).getByLabelText(/^German: 4.6%/)).toBeInTheDocument();
    act(() => useVoice.setState({ languages: ["uk", "en", "de", "ru", "ja", "da"] }));
    await userEvent.setup().click(screen.getByRole("button", { name: /Missing a language/ }));
    expect(
      within(row("Parakeet Ultra")).getByLabelText("Not supported: Japanese, Danish"),
    ).toBeInTheDocument();
  });

  it("groups installed, supported and partly supported models", async () => {
    vi.spyOn(dictation, "models").mockResolvedValue(installed("whisper-small"));
    useVoice.setState({ languages: ["ja"] });
    renderPage();
    const onMac = await screen.findByRole("group", { name: "On this Mac" });
    expect(within(onMac).getByText("Whisper Small")).toBeInTheDocument();
    expect(within(onMac).getByText("In use")).toBeInTheDocument();
    const forYou = screen.getByRole("group", { name: "For your languages" });
    expect(within(forYou).getByText("Whisper Large v3 Turbo")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Missing a language" })).toBeInTheDocument();
  });

  it("collapses the missing-language group until opened", async () => {
    useVoice.setState({ languages: ["ja"] });
    renderPage();
    const toggle = await screen.findByRole("button", { name: /Missing a language \(2\)/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Parakeet Ultra")).not.toBeInTheDocument();
    await userEvent.setup().click(toggle);
    expect(row("Parakeet Ultra")).toHaveTextContent("—");
  });

  it("moves the Recommended badge when the languages change", async () => {
    renderPage();
    await screen.findByText("Parakeet Ultra");
    expect(within(row("Parakeet Ultra")).getByText("Recommended")).toBeInTheDocument();
    expect(within(row("Parakeet TDT 0.6B v3")).getByText("Faster")).toBeInTheDocument();
    act(() => useVoice.setState({ languages: ["ja"] }));
    expect(within(row("Whisper Large v3 Turbo")).getByText("Recommended")).toBeInTheDocument();
    expect(within(row("Whisper Large v3")).getByText("More accurate")).toBeInTheDocument();
  });

  it("downloads a model from its row", async () => {
    const download = vi.spyOn(dictation, "download").mockResolvedValue(undefined);
    renderPage();
    await screen.findByText("Whisper Small");
    await userEvent
      .setup()
      .click(within(row("Whisper Small")).getByRole("button", { name: "Download" }));
    expect(download).toHaveBeenCalledWith("whisper-small");
  });

  it("offers to delete files of earlier versions", async () => {
    vi.spyOn(dictation, "legacyModels").mockResolvedValue([
      { name: "ggml-small-q5_1.bin", sizeBytes: 190_000_000 },
    ]);
    const remove = vi.spyOn(dictation, "deleteLegacyModels").mockResolvedValue(undefined);
    renderPage();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Delete unused models" }));
    expect(remove).toHaveBeenCalled();
  });

  it("offers the language detector only for Auto-detect", async () => {
    const download = vi.spyOn(dictation, "download").mockResolvedValue(undefined);
    renderPage();
    const notice = await screen.findByText("Language detector");
    const detector = notice.closest("[id='language-detector']") as HTMLElement;
    await userEvent.setup().click(within(detector).getByRole("button", { name: "Download" }));
    expect(download).toHaveBeenCalledWith(LANGUAGE_DETECTOR_MODEL);
    act(() => useVoice.setState({ language: "uk" }));
    expect(await screen.findByText("Whisper Small")).toBeInTheDocument();
    expect(screen.queryByText("Language detector")).not.toBeInTheDocument();
  });
});
