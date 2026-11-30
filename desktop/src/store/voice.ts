import { create } from "zustand";
import { persist } from "zustand/middleware";

import {
  DEFAULT_DICTATION_LANGUAGES,
  DEFAULT_DICTATION_MODEL,
  LEGACY_DICTATION_MODELS,
} from "@/lib/dictation";
import { preferenceStorage } from "@/store/preferences/storage";

interface VoiceState {
  /** Catalog id of the speech model to transcribe with. */
  model: string;
  /** Whisper language code, or "auto". */
  language: string;
  languages: string[];
  projectWords: Partial<Record<string, string>>;
  /** Words and names to spell exactly, comma or newline separated. */
  customWords: string;
  /** Input device name; null follows the system default. */
  device: string | null;
  keepRecording: boolean;
  /** Set when an earlier release's Whisper model was in use, so Voice can offer the new default. */
  legacyModel: boolean;
  setModel: (model: string) => void;
  setLanguages: (languages: string[]) => void;
  setProjectWords: (project: string, words: string) => void;
  setLanguage: (language: string) => void;
  setCustomWords: (words: string) => void;
  setDevice: (device: string | null) => void;
  setKeepRecording: (keepRecording: boolean) => void;
}

export const useVoice = create<VoiceState>()(
  persist(
    (set) => ({
      model: DEFAULT_DICTATION_MODEL,
      language: "auto",
      languages: DEFAULT_DICTATION_LANGUAGES,
      projectWords: {},
      customWords: "",
      device: null,
      keepRecording: false,
      legacyModel: false,
      setModel: (model) => set({ model }),
      setLanguages: (languages) => {
        if (!languages.length) return;
        set((state) => ({
          languages,
          language: languages.includes(state.language) ? state.language : "auto",
        }));
      },
      setProjectWords: (project, words) =>
        set((state) => ({ projectWords: { ...state.projectWords, [project]: words } })),
      setLanguage: (language) => set({ language }),
      setCustomWords: (customWords) => set({ customWords }),
      setDevice: (device) => set({ device }),
      setKeepRecording: (keepRecording) => set({ keepRecording }),
    }),
    { name: "wf-voice", storage: preferenceStorage("voice"), version: 3, migrate: migrateVoice },
  ),
);

/**
 * Move settings of an earlier release to the current model catalog.
 * @param persisted the stored settings
 * @param version the version they were stored with
 * @returns settings whose model is in the current catalog and whose fixed language is one
 *   of the languages spoken
 */
export function migrateVoice(persisted: unknown, version: number): VoiceState {
  let state = (persisted ?? {}) as VoiceState;
  if (version < 2 && LEGACY_DICTATION_MODELS.includes(state.model)) {
    state = { ...state, model: DEFAULT_DICTATION_MODEL, legacyModel: true };
  }
  const languages = state.languages ?? DEFAULT_DICTATION_LANGUAGES;
  if (
    version < 3 &&
    state.language &&
    state.language !== "auto" &&
    !languages.includes(state.language)
  ) {
    state = { ...state, languages: [...languages, state.language] };
  }
  return state;
}

export function projectVocabulary(
  words: VoiceState["projectWords"],
  project?: string | null,
): string {
  return project && Object.prototype.hasOwnProperty.call(words, project)
    ? (words[project] ?? "")
    : "";
}
