import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DEFAULT_DICTATION_MODEL,
  dictation,
  DICTATION_LANGUAGES,
  type DictationModel,
  formatBytes,
  isDesktopShell,
} from "@/lib/dictation";
import { useVoice } from "@/store/voice";

import {
  SettingsBadge,
  settingsControl,
  SettingsNote,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  Toggle,
} from "../primitives";
import { LanguageDetectorNotice } from "./VoiceModelNotices";
import { SpokenLanguages, VoiceVocabulary } from "./VoiceRecognition";

const MODELS_KEY = ["dictation", "models"];

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  const refresh = () => queryClient.invalidateQueries({ queryKey: MODELS_KEY });

  const remove = async () => {
    try {
      await dictation.deleteModel(model.id);
    } catch (error) {
      toast.error(message(error));
    }
    await refresh();
  };

  if (progress !== undefined) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-[0.75rem] tabular-nums text-muted-foreground">{progress}%</span>
        <Button type="button" variant="ghost" size="sm" onClick={() => void remove()}>
          Cancel
        </Button>
      </div>
    );
  }
  if (!model.installed) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={onDownload}>
        Download
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      {!active && (
        <Button type="button" variant="outline" size="sm" onClick={() => setModel(model.id)}>
          Use
        </Button>
      )}
      <Button type="button" variant="ghost" size="sm" onClick={() => void remove()}>
        Delete
      </Button>
    </div>
  );
}

export default function VoicePage() {
  const queryClient = useQueryClient();
  const desktop = isDesktopShell();
  const voice = useVoice();
  const [progress, setProgress] = useState<Record<string, number>>({});

  const models = useQuery({ queryKey: MODELS_KEY, queryFn: dictation.models, enabled: desktop });
  const backend = useQuery({
    queryKey: ["dictation", "cpu"],
    queryFn: dictation.isCpu,
    enabled: desktop,
  });
  const devices = useQuery({
    queryKey: ["dictation", "devices"],
    queryFn: dictation.devices,
    enabled: desktop,
  });

  useEffect(() => {
    let unlisten = () => {};
    let live = true;
    void dictation
      .onProgress(({ id, downloaded, total }) => {
        const percent = total ? Math.floor((downloaded / total) * 100) : 0;
        setProgress((prev) => ({ ...prev, [id]: percent }));
      })
      .then((fn) => {
        if (live) unlisten = fn;
        else fn();
      });
    return () => {
      live = false;
      unlisten();
    };
  }, []);

  const speechModels = models.data?.filter((m) => m.role === "asr") ?? [];
  const installed = speechModels.filter((m) => m.installed);

  const download = async (id: string) => {
    setProgress((prev) => ({ ...prev, [id]: 0 }));
    try {
      await dictation.download(id);
      const speech = models.data?.find((m) => m.id === id)?.role === "asr";
      if (speech && !installed.length) voice.setModel(id);
    } catch (error) {
      toast.error(message(error));
    } finally {
      setProgress(({ [id]: _, ...rest }) => rest);
      await queryClient.invalidateQueries({ queryKey: MODELS_KEY });
    }
  };

  const notices = {
    models: models.data ?? [],
    progress,
    onDownload: (id: string) => void download(id),
  };
  const activeModel =
    installed.find((m) => m.id === voice.model)?.id ?? installed[0]?.id ?? voice.model;

  return (
    <SettingsPage page="voice">
      {!desktop && (
        <SettingsSection title="Availability">
          <SettingsNote>Voice input is available in the Warpforge desktop app.</SettingsNote>
        </SettingsSection>
      )}
      <SettingsSection id="speech-model" title="Speech model">
        {speechModels.map((model) => {
          const active = model.installed && model.id === activeModel;
          return (
            <SettingsRow
              key={model.id}
              title={model.label}
              meta={
                <>
                  <SettingsBadge>{formatBytes(model.sizeBytes)}</SettingsBadge>
                  {model.id === DEFAULT_DICTATION_MODEL && (
                    <SettingsBadge>Recommended</SettingsBadge>
                  )}
                  {active && <SettingsBadge>In use</SettingsBadge>}
                </>
              }
              description={model.description}
              control={
                <ModelControl
                  model={model}
                  active={active}
                  progress={progress[model.id]}
                  onDownload={() => void download(model.id)}
                />
              }
            />
          );
        })}
        {backend.data && <SettingsNote>Running on CPU.</SettingsNote>}
        {models.isError && <SettingsNote>{message(models.error)}</SettingsNote>}
        <SettingsNote>
          Models download once to ~/.warpforge/models. Speech is transcribed on this Mac and never
          uploaded.
        </SettingsNote>
      </SettingsSection>

      <SettingsSection title="Recognition">
        <SettingsRow
          id="dictation-language"
          title="Language"
          description="What you speak. Auto-detect picks one of your languages at the start of each dictation."
          hint="Pick a language when short phrases come out in the wrong one."
          control={
            <select
              value={voice.language}
              onChange={(e) => voice.setLanguage(e.target.value)}
              className={`${settingsControl} max-w-56`}
              aria-label="Dictation language"
            >
              {DICTATION_LANGUAGES.map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          }
        />
        <SpokenLanguages />
        <LanguageDetectorNotice {...notices} />
      </SettingsSection>

      <VoiceVocabulary />

      <SettingsSection title="Microphone">
        <SettingsRow
          id="dictation-microphone"
          title="Input device"
          description="The microphone voice input records from."
          control={
            <select
              value={voice.device ?? ""}
              onChange={(e) => voice.setDevice(e.target.value || null)}
              className={`${settingsControl} max-w-56`}
              aria-label="Microphone"
            >
              <option value="">System default</option>
              {(devices.data ?? []).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          }
        />
      </SettingsSection>

      <SettingsSection id="dictation-diagnostics" title="Diagnostics">
        <SettingsRow
          title="Keep the last recording"
          description="Save the audio sent for transcription to ~/.warpforge/dictation/last.wav. Each dictation overwrites the previous recording."
          control={
            <Toggle
              id="keep-dictation-recording"
              label="Keep the last recording"
              checked={voice.keepRecording}
              disabled={!desktop}
              onChange={voice.setKeepRecording}
            />
          }
        />
        <SettingsRow
          title="Last recording"
          description="Listen to the saved audio to check missing or garbled words."
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!desktop}
              onClick={() =>
                void dictation.showRecording().catch((error) => toast.error(message(error)))
              }
            >
              Show in Finder
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPage>
  );
}
