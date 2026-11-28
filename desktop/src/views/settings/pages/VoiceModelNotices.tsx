import { Button } from "@/components/ui/button";
import {
  DEFAULT_DICTATION_MODEL,
  type DictationModel,
  formatBytes,
  LANGUAGE_DETECTOR_MODEL,
} from "@/lib/dictation";
import { useVoice } from "@/store/voice";

import { SettingsBadge, SettingsRow } from "../primitives";

interface NoticeProps {
  models: DictationModel[];
  progress: Record<string, number>;
  onDownload: (id: string) => void;
}

function DownloadControl({
  model,
  progress,
  onDownload,
}: {
  model: DictationModel;
  progress: number | undefined;
  onDownload: (id: string) => void;
}) {
  if (progress !== undefined) {
    return <span className="text-[0.75rem] tabular-nums text-muted-foreground">{progress}%</span>;
  }
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => onDownload(model.id)}>
      Download
    </Button>
  );
}

/**
 * Offers the new default speech model to someone who used a Whisper model of an earlier release.
 * @param props catalog models, download progress by id, and the download action
 * @returns the notice row, or null when it does not apply
 */
export function NewDefaultModelNotice({ models, progress, onDownload }: NoticeProps) {
  const legacyModel = useVoice((s) => s.legacyModel);
  const model = models.find((m) => m.id === DEFAULT_DICTATION_MODEL);
  if (!legacyModel || !model || model.installed) return null;
  return (
    <SettingsRow
      id="new-default-model"
      title={`New default: ${model.label}`}
      meta={<SettingsBadge>{formatBytes(model.sizeBytes)}</SettingsBadge>}
      description="Faster and more accurate for Ukrainian, Russian, English and other European languages. Your earlier Whisper models are no longer used and can be deleted from ~/.warpforge/models."
      control={
        <DownloadControl model={model} progress={progress[model.id]} onDownload={onDownload} />
      }
    />
  );
}

/**
 * Offers the language detector while the language is Auto-detect.
 * @param props catalog models, download progress by id, and the download action
 * @returns the notice row, or null when it does not apply
 */
export function LanguageDetectorNotice({ models, progress, onDownload }: NoticeProps) {
  const language = useVoice((s) => s.language);
  const model = models.find((m) => m.id === LANGUAGE_DETECTOR_MODEL);
  if (language !== "auto" || !model || model.installed) return null;
  return (
    <SettingsRow
      id="language-detector"
      title="Language detection"
      meta={<SettingsBadge>{formatBytes(model.sizeBytes)}</SettingsBadge>}
      description="Auto-detect works best with this small detector: it picks one of your languages at the start of each dictation. Without it the speech model guesses the language itself."
      control={
        <DownloadControl model={model} progress={progress[model.id]} onDownload={onDownload} />
      }
    />
  );
}
