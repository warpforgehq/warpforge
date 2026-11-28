import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleHelp, Download, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { dictation, type DictationModel, formatBytes, isDesktopShell } from "@/lib/dictation";
import { rankModels } from "@/lib/dictationModels";
import { useVoice } from "@/store/voice";

import { SettingsNote, SettingsSection } from "../primitives";
import { ModelTable } from "./VoiceModelTable";

export const MODELS_KEY = ["dictation", "models"];
const LEGACY_KEY = ["dictation", "legacy"];

const GRADES_HELP =
  "Grades are word error rates on the FLEURS public speech test set, from A (under 5%) to F (over 30%).";

/**
 * Message of a thrown value.
 * @param error what was thrown
 * @returns its message
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function IconAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="size-7 text-muted-foreground [&_svg]:size-3.5"
    >
      {children}
    </Button>
  );
}

function ProgressRing({ percent }: { percent: number }) {
  return (
    <span className="relative flex items-center justify-center">
      <svg viewBox="0 0 20 20" style={{ width: "1.25rem", height: "1.25rem" }} aria-hidden>
        <circle
          cx="10"
          cy="10"
          r="8"
          fill="none"
          strokeWidth="2"
          className="stroke-foreground/15"
        />
        <circle
          cx="10"
          cy="10"
          r="8"
          fill="none"
          strokeWidth="2"
          pathLength={100}
          strokeDasharray={`${percent} 100`}
          strokeLinecap="round"
          transform="rotate(-90 10 10)"
          className="stroke-foreground/70 transition-[stroke-dasharray]"
        />
      </svg>
      <X aria-hidden style={{ position: "absolute", width: "0.625rem", height: "0.625rem" }} />
    </span>
  );
}

function ModelControl({
  model,
  active,
  progress,
  onDownload,
}: {
  model: DictationModel;
  active: boolean;
  progress: number | undefined;
  onDownload: () => void;
}) {
  const queryClient = useQueryClient();
  const setModel = useVoice((s) => s.setModel);

  const remove = async () => {
    try {
      await dictation.deleteModel(model.id);
    } catch (error) {
      toast.error(errorMessage(error));
    }
    await queryClient.invalidateQueries({ queryKey: MODELS_KEY });
  };

  if (progress !== undefined) {
    return (
      <IconAction label={`Cancel download (${progress}%)`} onClick={() => void remove()}>
        <ProgressRing percent={progress} />
      </IconAction>
    );
  }
  if (!model.installed) {
    return (
      <IconAction label="Download" onClick={onDownload}>
        <Download aria-hidden />
      </IconAction>
    );
  }
  return (
    <div className="flex items-center gap-1">
      {!active && (
        <Button type="button" variant="outline" size="sm" onClick={() => setModel(model.id)}>
          Use
        </Button>
      )}
      <IconAction label="Delete" onClick={() => void remove()}>
        <Trash2 aria-hidden />
      </IconAction>
    </div>
  );
}

function showLanguages() {
  const row = document.getElementById("spoken-languages");
  row?.querySelector("details")?.setAttribute("open", "");
  row?.scrollIntoView({ block: "center", behavior: "smooth" });
  row?.focus({ preventScroll: true });
}

function LegacyFiles() {
  const queryClient = useQueryClient();
  const legacy = useQuery({
    queryKey: LEGACY_KEY,
    queryFn: dictation.legacyModels,
    enabled: isDesktopShell(),
  });
  const files = legacy.data ?? [];
  if (!files.length) return null;
  const remove = async () => {
    try {
      await dictation.deleteLegacyModels();
    } catch (error) {
      toast.error(errorMessage(error));
    }
    await queryClient.invalidateQueries({ queryKey: LEGACY_KEY });
  };
  return (
    <div className="flex items-center justify-between gap-4 px-3.5 py-2 text-[0.75rem] text-muted-foreground/80">
      <span>
        Files from earlier versions, {formatBytes(files.reduce((sum, f) => sum + f.sizeBytes, 0))}
      </span>
      <Button type="button" variant="ghost" size="sm" onClick={() => void remove()}>
        Delete unused models
      </Button>
    </div>
  );
}

/**
 * The Speech model section: speech models graded for the languages you speak.
 * @param props catalog models, whether transcription runs on CPU, a load error,
 *   download progress by id and the download action
 * @returns the section
 */
export function SpeechModels({
  models,
  cpu,
  error,
  progress,
  onDownload,
}: {
  models: DictationModel[];
  cpu: boolean;
  error: unknown;
  progress: Record<string, number>;
  onDownload: (id: string) => void;
}) {
  const languages = useVoice((s) => s.languages);
  const chosen = useVoice((s) => s.model);
  const installed = models.filter((m) => m.role === "asr" && m.installed);
  const activeModel = installed.find((m) => m.id === chosen)?.id ?? installed[0]?.id ?? chosen;

  return (
    <SettingsSection
      id="speech-model"
      title="Speech model"
      actions={
        <div className="flex items-center gap-2 text-[0.75rem] text-muted-foreground">
          <span role="img" aria-label={GRADES_HELP} title={GRADES_HELP} className="cursor-help">
            <CircleHelp className="size-3.5" aria-hidden />
          </span>
          <button type="button" onClick={showLanguages} className="hover:text-foreground">
            Change languages
          </button>
        </div>
      }
    >
      <ModelTable
        languages={languages}
        groups={rankModels(models, languages, cpu)}
        activeModel={activeModel}
        renderAction={({ model }) => (
          <ModelControl
            model={model}
            active={model.installed && model.id === activeModel}
            progress={progress[model.id]}
            onDownload={() => onDownload(model.id)}
          />
        )}
      />
      <LegacyFiles />
      {cpu && <SettingsNote>Running on CPU.</SettingsNote>}
      {error !== null && error !== undefined && <SettingsNote>{errorMessage(error)}</SettingsNote>}
      <SettingsNote>
        Models download once to ~/.warpforge/models. Speech is transcribed on this Mac and never
        uploaded.
      </SettingsNote>
    </SettingsSection>
  );
}
