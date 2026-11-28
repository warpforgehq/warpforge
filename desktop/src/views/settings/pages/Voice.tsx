import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { dictation, isDesktopShell } from "@/lib/dictation";
import { useVoice } from "@/store/voice";

import {
  settingsControl,
  SettingsNote,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  Toggle,
} from "../primitives";
import { DictationLanguage, SpokenLanguages } from "./VoiceLanguages";
import { LanguageDetectorNotice } from "./VoiceModelNotices";
import { errorMessage as message, MODELS_KEY, SpeechModels } from "./VoiceModels";
import { VoiceVocabulary } from "./VoiceRecognition";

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

  return (
    <SettingsPage page="voice">
      {!desktop && (
        <SettingsSection title="Availability">
          <SettingsNote>Voice input is available in the Warpforge desktop app.</SettingsNote>
        </SettingsSection>
      )}
      <SpeechModels
        models={models.data ?? []}
        cpu={backend.data ?? false}
        error={models.error}
        progress={progress}
        onDownload={notices.onDownload}
      />

      <SettingsSection title="Recognition">
        <DictationLanguage />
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
