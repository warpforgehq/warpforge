import { create } from "zustand";
import { persist } from "zustand/middleware";

import { DEFAULT_DICTATION_LANGUAGES, DEFAULT_DICTATION_MODEL } from "@/lib/dictation";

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
      setModel: (model) => set({ model }),
      setLanguages: (languages) => {
        if (languages.length) set({ languages });
      },
      setProjectWords: (project, words) =>
        set((state) => ({ projectWords: { ...state.projectWords, [project]: words } })),
      setLanguage: (language) => set({ language }),
      setCustomWords: (customWords) => set({ customWords }),
      setDevice: (device) => set({ device }),
      setKeepRecording: (keepRecording) => set({ keepRecording }),
    }),
    { name: "wf-voice", version: 1 },
  ),
);

export function projectVocabulary(
  words: VoiceState["projectWords"],
  project?: string | null,
): string {
  return project && Object.prototype.hasOwnProperty.call(words, project)
    ? (words[project] ?? "")
    : "";
}
