import { describe, expect, it } from "vitest";

import { DEFAULT_DICTATION_MODEL } from "@/lib/dictation";

import { migrateVoice, useVoice } from "./voice";

describe("migrateVoice", () => {
  it("moves an earlier Whisper model to the new default and flags it", () => {
    const state = migrateVoice({ model: "large-v3-turbo-q5_0", language: "uk" }, 1);
    expect(state.model).toBe(DEFAULT_DICTATION_MODEL);
    expect(state.legacyModel).toBe(true);
    expect(state.language).toBe("uk");
  });

  it("keeps a current catalog model", () => {
    expect(migrateVoice({ model: "whisper-small" }, 1).model).toBe("whisper-small");
    expect(migrateVoice({ model: "whisper-small" }, 1).legacyModel).toBeUndefined();
  });

  it("adds a fixed language to the languages spoken", () => {
    expect(migrateVoice({ language: "de", languages: ["uk", "en"] }, 2).languages).toEqual([
      "uk",
      "en",
      "de",
    ]);
    expect(migrateVoice({ language: "auto", languages: ["uk"] }, 2).languages).toEqual(["uk"]);
  });
});

describe("setLanguages", () => {
  it("falls back to Auto when the fixed language is removed", () => {
    useVoice.setState({ language: "ru", languages: ["uk", "ru", "en"] });
    useVoice.getState().setLanguages(["uk", "ru"]);
    expect(useVoice.getState().language).toBe("ru");
    useVoice.getState().setLanguages(["uk"]);
    expect(useVoice.getState().language).toBe("auto");
  });

  it("never empties the list", () => {
    useVoice.setState({ languages: ["uk"] });
    useVoice.getState().setLanguages([]);
    expect(useVoice.getState().languages).toEqual(["uk"]);
  });
});
