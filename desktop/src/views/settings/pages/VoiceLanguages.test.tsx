import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_DICTATION_LANGUAGES } from "@/lib/dictation";
import { useVoice } from "@/store/voice";

import { DictationLanguage, SpokenLanguages } from "./VoiceLanguages";

function renderLanguages() {
  render(
    <>
      <DictationLanguage />
      <SpokenLanguages />
    </>,
  );
}

function languageOptions(): string[] {
  const select = screen.getByRole("combobox", { name: "Dictation language" });
  return Array.from((select as HTMLSelectElement).options).map((o) => o.text);
}

describe("Voice languages", () => {
  beforeEach(() => useVoice.setState({ languages: ["uk", "en"], language: "auto" }));
  afterEach(() => useVoice.setState({ languages: DEFAULT_DICTATION_LANGUAGES, language: "auto" }));

  it("removes a language with its chip", async () => {
    renderLanguages();
    await userEvent.setup().click(screen.getByRole("button", { name: "Remove English" }));
    expect(useVoice.getState().languages).toEqual(["uk"]);
    expect(screen.queryByRole("button", { name: "Remove English" })).not.toBeInTheDocument();
  });

  it("keeps the last language", () => {
    useVoice.setState({ languages: ["uk"] });
    renderLanguages();
    expect(screen.getByRole("button", { name: "Remove Ukrainian" })).toBeDisabled();
  });

  it("adds a language from the searchable menu with native names", async () => {
    const user = userEvent.setup();
    renderLanguages();
    await user.click(screen.getByRole("button", { name: "Add language" }));
    await user.type(await screen.findByRole("textbox", { name: "Search languages" }), "japan");
    const item = screen.getByRole("menuitemcheckbox", { name: "日本語 — Japanese" });
    expect(screen.queryByRole("menuitemcheckbox", { name: /Ukrainian/ })).not.toBeInTheDocument();
    await user.click(item);
    expect(useVoice.getState().languages).toEqual(["uk", "en", "ja"]);
    expect(screen.getByRole("menuitemcheckbox", { name: "日本語 — Japanese" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Remove Japanese" })).toBeInTheDocument();
  });

  it("offers Auto and only the languages spoken", () => {
    renderLanguages();
    expect(languageOptions()).toEqual(["Auto (among my languages)", "Ukrainian", "English"]);
  });

  it("falls back to Auto when the fixed language is removed", async () => {
    const user = userEvent.setup();
    renderLanguages();
    await user.selectOptions(screen.getByRole("combobox", { name: "Dictation language" }), "en");
    expect(useVoice.getState().language).toBe("en");
    await user.click(screen.getByRole("button", { name: "Remove English" }));
    expect(useVoice.getState().language).toBe("auto");
    expect(screen.getByRole("combobox", { name: "Dictation language" })).toHaveValue("auto");
    expect(languageOptions()).toEqual(["Auto (among my languages)", "Ukrainian"]);
  });
});
