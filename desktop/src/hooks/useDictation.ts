import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";

import {
  DEFAULT_DICTATION_MODEL,
  dictation,
  type DictationContext,
  pickInstalledModel,
} from "@/lib/dictation";
import { projectVocabulary, useVoice } from "@/store/voice";

export type DictationPhase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "recording"; level: number; elapsedMs: number }
  | { kind: "transcribing" }
  | { kind: "cancelling" }
  | { kind: "needsModel" }
  | { kind: "downloading"; downloaded: number; total: number };

export interface Dictation {
  phase: DictationPhase;
  /** Start when idle, stop and transcribe when recording. */
  toggle: () => void;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  finishForSend: () => boolean;
  cancel: (reason?: "navigation") => Promise<void>;
  downloadDefault: () => Promise<void>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function dictationCanFinish(phase: DictationPhase): boolean {
  return phase.kind === "starting" || phase.kind === "recording" || phase.kind === "transcribing";
}

interface Recording {
  id: string;
  model: string;
  finish: boolean;
  send: boolean;
  cancelled: boolean;
}

export function useDictation(
  onTranscript: (text: string, send: boolean) => void,
  context?: DictationContext,
  onPendingChange?: (pending: boolean) => void,
): Dictation {
  const [phase, setPhaseState] = useState<DictationPhase>({ kind: "idle" });
  const phaseRef = useRef(phase);
  const recordingRef = useRef<Recording | null>(null);
  const latest = useRef({ onTranscript, context, onPendingChange });
  useLayoutEffect(() => {
    latest.current = { onTranscript, context, onPendingChange };
  });

  const setPhase = useCallback((next: DictationPhase) => {
    const wasPending = dictationCanFinish(phaseRef.current);
    const pending = dictationCanFinish(next);
    phaseRef.current = next;
    setPhaseState(next);
    if (pending !== wasPending) latest.current.onPendingChange?.(pending);
  }, []);

  const clear = useCallback(
    (recording: Recording) => {
      if (recordingRef.current !== recording) return;
      recordingRef.current = null;
      setPhase({ kind: "idle" });
    },
    [setPhase],
  );

  const stop = useCallback(async () => {
    const recording = recordingRef.current;
    if (!recording || recording.cancelled) return;
    const current = phaseRef.current.kind;
    if (current === "starting") {
      recording.finish = true;
      return;
    }
    if (current !== "recording") return;
    setPhase({ kind: "transcribing" });
    const { language, languages, customWords, projectWords, keepRecording } = useVoice.getState();
    const { project, branch } = latest.current.context ?? {};
    try {
      const text = await dictation.stop(recording.id, {
        model: recording.model,
        language,
        languages,
        customWords,
        keepRecording,
        projectWords: projectVocabulary(projectWords, project),
        hints: [project, branch].filter((hint): hint is string => !!hint),
      });
      if (!recording.cancelled) {
        const heardSpeech = Boolean(text.trim());
        if (heardSpeech || recording.send) latest.current.onTranscript(text, recording.send);
        if (!heardSpeech) toast.info("No speech was heard.");
      }
    } catch (error) {
      if (!recording.cancelled) {
        const detail = message(error);
        toast.error(recording.send ? `Draft kept. Dictation failed. ${detail}` : detail);
      }
    }
    clear(recording);
  }, [clear, setPhase]);

  const finishForSend = useCallback(() => {
    const recording = recordingRef.current;
    if (!recording) return false;
    if (!recording.cancelled && dictationCanFinish(phaseRef.current)) {
      recording.send = true;
      void stop();
    }
    return true;
  }, [stop]);

  const cancel = useCallback(
    async (reason?: "navigation") => {
      const current = phaseRef.current.kind;
      if (current === "needsModel") setPhase({ kind: "idle" });
      const recording = recordingRef.current;
      if (!recording || recording.cancelled) return;
      recording.cancelled = true;
      if (reason === "navigation") toast.info("Dictation discarded.");
      if (current === "starting") return;
      setPhase({ kind: "cancelling" });
      try {
        await dictation.cancel(recording.id);
      } catch (error) {
        toast.error(message(error));
      }
      if (current === "recording") clear(recording);
    },
    [clear, setPhase],
  );

  const start = useCallback(async () => {
    if (phaseRef.current.kind !== "idle") return;
    const recording: Recording = {
      id: crypto.randomUUID?.() ?? Math.random().toString(36),
      model: DEFAULT_DICTATION_MODEL,
      finish: false,
      send: false,
      cancelled: false,
    };
    recordingRef.current = recording;
    setPhase({ kind: "starting" });
    try {
      const { model, device } = useVoice.getState();
      const installed = pickInstalledModel(await dictation.models(), model);
      if (recording.cancelled) {
        clear(recording);
        return;
      }
      if (!installed) {
        recordingRef.current = null;
        setPhase({ kind: "needsModel" });
        return;
      }
      recording.model = installed;
      await dictation.start(recording.id, device);
      if (recording.cancelled) {
        await dictation.cancel(recording.id);
        clear(recording);
        return;
      }
      setPhase({ kind: "recording", level: 0, elapsedMs: 0 });
      if (recording.finish) await stop();
    } catch (error) {
      if (!recording.cancelled) toast.error(message(error));
      clear(recording);
    }
  }, [clear, setPhase, stop]);

  const toggle = useCallback(() => {
    const current = phaseRef.current.kind;
    if (current === "idle") void start();
    else if (current === "recording" || current === "starting") void stop();
    else if (current === "needsModel") setPhase({ kind: "idle" });
  }, [setPhase, start, stop]);

  const downloadDefault = useCallback(async () => {
    setPhase({ kind: "downloading", downloaded: 0, total: 0 });
    try {
      await dictation.download(DEFAULT_DICTATION_MODEL);
      useVoice.getState().setModel(DEFAULT_DICTATION_MODEL);
      setPhase({ kind: "idle" });
      toast.success("Voice model ready. Press ⌘⇧D to dictate.");
    } catch (error) {
      toast.error(message(error));
      setPhase({ kind: "needsModel" });
    }
  }, [setPhase]);

  const isRecording = phase.kind === "recording";
  const downloading = phase.kind === "downloading";

  useEffect(() => {
    if (!isRecording) return;
    let unlisten: (() => void)[] = [];
    let live = true;
    void Promise.all([
      dictation.onLevel(({ id, level, elapsedMs }) => {
        if (recordingRef.current?.id === id && phaseRef.current.kind === "recording") {
          setPhase({ kind: "recording", level, elapsedMs });
        }
      }),
      dictation.onLimit((id) => {
        if (recordingRef.current?.id === id) void stop();
      }),
    ]).then((fns) => {
      if (live) unlisten = fns;
      else fns.forEach((fn) => fn());
    });
    return () => {
      live = false;
      unlisten.forEach((fn) => fn());
    };
  }, [isRecording, setPhase, stop]);

  useEffect(() => {
    if (!downloading) return;
    let unlisten = () => {};
    let live = true;
    void dictation
      .onProgress(({ id, downloaded, total }) => {
        if (id === DEFAULT_DICTATION_MODEL && phaseRef.current.kind === "downloading") {
          setPhase({ kind: "downloading", downloaded, total });
        }
      })
      .then((fn) => {
        if (live) unlisten = fn;
        else fn();
      });
    return () => {
      live = false;
      unlisten();
    };
  }, [downloading, setPhase]);

  const active =
    phase.kind === "recording" ||
    phase.kind === "starting" ||
    phase.kind === "transcribing" ||
    phase.kind === "needsModel";
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      void cancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, cancel]);

  useLayoutEffect(
    () => () => {
      const recording = recordingRef.current;
      if (!recording) return;
      recordingRef.current = null;
      if (!recording.cancelled) toast.info("Dictation discarded.");
      recording.cancelled = true;
      if (dictationCanFinish(phaseRef.current)) latest.current.onPendingChange?.(false);
      void dictation.cancel(recording.id).catch(() => {});
    },
    [],
  );

  return { phase, toggle, start, stop, finishForSend, cancel, downloadDefault };
}
