import {
  DEFAULT_DICTATION_MODEL,
  type DictationModel,
  LANGUAGE_DETECTOR_MODEL,
} from "@/lib/dictation";

const PARAKEET = ["en", "de", "ru", "uk"];
const WHISPER = ["en", "de", "ru", "uk", "ja"];

/**
 * @param id catalog id
 * @param fields the fields to replace
 * @returns a speech model that is not installed and has no benchmark
 */
export function speechModel(id: string, fields: Partial<DictationModel> = {}): DictationModel {
  return {
    id,
    label: id,
    description: "",
    role: "asr",
    languages: [],
    sizeBytes: 1,
    installed: false,
    isDefault: false,
    results: null,
    ...fields,
  };
}

function benchmarked(
  id: string,
  label: string,
  languages: string[],
  errors: Record<string, number>,
  accelerated: number,
  cpu: number,
): DictationModel {
  return speechModel(id, {
    label,
    languages,
    sizeBytes: 700_000_000,
    isDefault: id === DEFAULT_DICTATION_MODEL,
    results: {
      accuracy: Object.fromEntries(Object.entries(errors).map(([l, error]) => [l, { error }])),
      performance: { accelerated, cpu },
    },
  });
}

/** Speech models with the bundled catalog's benchmark numbers for a few languages. */
export const SPEECH_MODELS: DictationModel[] = [
  benchmarked(
    DEFAULT_DICTATION_MODEL,
    "Parakeet Ultra",
    PARAKEET,
    { de: 4.58, en: 4.26, ru: 5.63, uk: 5.71 },
    23,
    13.29,
  ),
  benchmarked(
    "parakeet-tdt-0.6b-v3",
    "Parakeet TDT 0.6B v3",
    PARAKEET,
    { de: 5.24, en: 4.83, ru: 6.54, uk: 6.84 },
    25.065,
    13.655,
  ),
  benchmarked(
    "whisper-large-v3-turbo",
    "Whisper Large v3 Turbo",
    WHISPER,
    { de: 4.54, en: 4.38, ja: 4.82, ru: 5.93, uk: 7.31 },
    3.095,
    1.43,
  ),
  benchmarked(
    "whisper-large-v3",
    "Whisper Large v3",
    WHISPER,
    { de: 4.13, en: 4.03, ja: 4.81, ru: 4.96, uk: 6.28 },
    1.995,
    0.97,
  ),
  benchmarked(
    "whisper-small",
    "Whisper Small",
    WHISPER,
    { de: 9.86, en: 6.51, ja: 12.81, ru: 11.9, uk: 20.42 },
    11.695,
    5.86,
  ),
];

/** Speech models plus the helper models the shell also lists. */
export const DICTATION_CATALOG: DictationModel[] = [
  ...SPEECH_MODELS,
  speechModel(LANGUAGE_DETECTOR_MODEL, { label: "VoxLingua107 Language ID", role: "langid" }),
  speechModel("silero-vad-v6.2", { label: "Silero VAD v6.2", role: "vad" }),
];
