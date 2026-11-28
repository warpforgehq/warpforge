import { Button } from "@/components/ui/button";
import { type DictationModel, formatBytes, LANGUAGE_DETECTOR_MODEL } from "@/lib/dictation";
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
