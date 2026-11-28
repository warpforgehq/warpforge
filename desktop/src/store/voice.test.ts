import { describe, expect, it } from "vitest";

import { DEFAULT_DICTATION_MODEL } from "@/lib/dictation";

import { migrateVoice } from "./voice";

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
});
