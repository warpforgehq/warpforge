import { toast } from "sonner";

/** What a catalog model does: speech recognition, language ID or voice activity. */
export type DictationModelRole = "asr" | "langid" | "vad";

/** Benchmark results: word error rate in percent per language, and speed as a multiple of real time. */
export interface DictationResults {
  accuracy: Record<string, { error: number }>;
  performance: { accelerated: number; cpu: number };
}

/** Speech model as listed by the desktop shell. */
export interface DictationModel {
  id: string;
  label: string;
  description: string;
  role: DictationModelRole;
  languages: string[];
  sizeBytes: number;
  installed: boolean;
  isDefault: boolean;
  results: DictationResults | null;
}

/** A model file of an earlier release left in the models directory. */
export interface LegacyModelFile {
  name: string;
  sizeBytes: number;
}

export interface DictationProgress {
  id: string;
  downloaded: number;
  total: number;
}

export interface DictationLevel {
  id: string;
  level: number;
  elapsedMs: number;
}

export const DEFAULT_DICTATION_MODEL = "parakeet-ultra";
export const DEFAULT_DICTATION_MODEL_BYTES = 740_363_168;
export const LANGUAGE_DETECTOR_MODEL = "lang-id-voxlingua107-ecapa";
export const LANGUAGE_DETECTOR_BYTES = 45_299_872;
/** Whisper models of earlier releases; their files stay on disk but are no longer offered. */
export const LEGACY_DICTATION_MODELS = ["large-v3-turbo-q5_0", "large-v3-q5_0", "small-q5_1"];
export const DEFAULT_DICTATION_LANGUAGES = ["uk", "ru", "en"];
export const MAX_RECORDING_MS = 5 * 60 * 1000;

/** Language codes offered in Settings, the three primary ones first. */
export const DICTATION_LANGUAGES: { code: string; label: string }[] = [
  { code: "auto", label: "Auto-detect" },
  { code: "uk", label: "Ukrainian" },
  { code: "ru", label: "Russian" },
  { code: "en", label: "English" },
  ...(
    [
      ["ar", "Arabic"],
      ["cs", "Czech"],
      ["da", "Danish"],
      ["de", "German"],
      ["el", "Greek"],
      ["es", "Spanish"],
      ["fi", "Finnish"],
      ["fr", "French"],
      ["he", "Hebrew"],
      ["hi", "Hindi"],
      ["hu", "Hungarian"],
      ["it", "Italian"],
      ["ja", "Japanese"],
      ["ka", "Georgian"],
      ["kk", "Kazakh"],
      ["ko", "Korean"],
      ["lt", "Lithuanian"],
      ["lv", "Latvian"],
      ["nl", "Dutch"],
      ["no", "Norwegian"],
      ["pl", "Polish"],
      ["pt", "Portuguese"],
      ["ro", "Romanian"],
      ["sk", "Slovak"],
      ["sv", "Swedish"],
      ["tr", "Turkish"],
      ["vi", "Vietnamese"],
      ["zh", "Chinese"],
    ] as const
  ).map(([code, label]) => ({ code, label })),
];

/**
 * A language's name in itself, e.g. "Українська" for `uk`.
 * @param code language code
 * @returns the native name, or the code when the platform has none
 */
export function nativeLanguageName(code: string): string {
  const name = new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
}

export function isDesktopShell(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktopShell()) throw new Error("Voice input is only available in the desktop app.");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

let eventApi: Promise<typeof import("@tauri-apps/api/event")> | undefined;

/** Subscribe to a shell event; returns the unsubscribe function. */
async function on<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
  if (!isDesktopShell()) return () => {};
  eventApi ??= import("@tauri-apps/api/event");
  const { listen } = await eventApi;
  return listen<T>(event, (e) => handler(e.payload));
}

export interface DictationContext {
  project?: string | null;
  branch?: string | null;
}

interface Recognition {
  model: string;
  language: string;
  languages: string[];
  customWords: string;
  projectWords: string;
  hints: string[];
  keepRecording?: boolean;
}

export const dictation = {
  models: () => call<DictationModel[]>("dictation_models"),
  devices: () => call<string[]>("dictation_devices"),
  isCpu: () => call<boolean>("dictation_is_cpu"),
  showRecording: () => call<void>("dictation_show_recording"),
  start: (id: string, device: string | null) => call<void>("dictation_start", { id, device }),
  stop: async (id: string, options: Recognition): Promise<string> => {
    const result = await call<string | { text: string; warning: string | null }>("dictation_stop", {
      id,
      options,
    });
    if (typeof result === "string") return result;
    if (result.warning) toast.warning(result.warning);
    return result.text;
  },
  cancel: (id: string) => call<void>("dictation_cancel", { id }),
  download: (id: string) => call<void>("dictation_download", { id }),
  deleteModel: (id: string) => call<void>("dictation_delete_model", { id }),
  legacyModels: () => call<LegacyModelFile[]>("dictation_legacy_models"),
  deleteLegacyModels: () => call<void>("dictation_delete_legacy_models"),
  onLevel: (handler: (level: DictationLevel) => void) => on("dictation:level", handler),
  onLimit: (handler: (id: string) => void) => on("dictation:limit", handler),
  onProgress: (handler: (progress: DictationProgress) => void) => on("dictation:progress", handler),
};

/**
 * The speech model to record with: the chosen one if installed, else any installed one.
 * @param models catalog models from the desktop shell
 * @param chosen the model id from settings
 * @returns an installed speech model id, or null when none is downloaded
 */
export function pickInstalledModel(models: DictationModel[], chosen: string): string | null {
  const installed = models.filter((m) => m.installed && m.role === "asr");
  return (installed.find((m) => m.id === chosen) ?? installed[0])?.id ?? null;
}

/**
 * Insert dictated text over the selection, adding a space on either side
 * only where the surrounding text needs one.
 */
export function insertTranscript(
  value: string,
  start: number,
  end: number,
  text: string,
): { value: string; caret: number } {
  const spoken = text.trim();
  if (!spoken) return { value, caret: end };
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^[\s.,!?;:)\]]/.test(after) ? " " : "";
  const inserted = `${lead}${spoken}${trail}`;
  return { value: `${before}${inserted}${after}`, caret: before.length + inserted.length };
}

export function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}
