import type { Scene } from "./scenes";
import type { Beat } from "./scenes/types";

/** How long the finished run stays on screen before the demo replays. */
const REPLAY_PAUSE_MS = 6000;
/** How long after a visitor's last click or key the scene starts over. */
const VISITOR_IDLE_MS = 45_000;

interface Stage {
  /** Play one beat; may return what cancels it, which answers whether it had not landed yet. */
  perform: (beat: Beat) => (() => boolean) | undefined;
  /** Put the world back to where the scene starts. */
  restart: () => void;
  /** Called whenever playback starts or stops. */
  onPlaying: (playing: boolean) => void;
}

export interface Playback {
  pause: () => void;
  play: () => void;
  replay: () => void;
  /** The visitor acted in the app: what they do next must not be undone by the script. */
  yieldToVisitor: () => void;
  stop: () => void;
}

/**
 * Play a scene's script in a loop. Timers are chained rather than scheduled
 * up front, so a throttled background tab resumes where it left off.
 * @param scene The scene, already seeded.
 * @param stage What a beat and a restart do.
 * @returns The controls.
 */
export function playScene(scene: Scene, stage: Stage): Playback {
  let beats = scene.script();
  let next = 0;
  let paused = false;
  let touched = false;
  let timer: ReturnType<typeof setTimeout>;
  let cancelBeat = () => false;

  const halt = () => {
    clearTimeout(timer);
    // Play it again on resume.
    if (cancelBeat()) next--;
    cancelBeat = () => false;
  };
  const step = () => {
    if (next === beats.length) {
      timer = setTimeout(replay, scene.hold ?? REPLAY_PAUSE_MS);
      return;
    }
    const beat = beats[next];
    timer = setTimeout(() => {
      cancelBeat = stage.perform(beat) ?? (() => false);
      next++;
      step();
    }, beat.after);
  };
  const replay = () => {
    halt();
    paused = false;
    touched = false;
    stage.restart();
    beats = scene.script();
    next = 0;
    stage.onPlaying(true);
    step();
  };

  stage.onPlaying(true);
  step();
  return {
    pause: () => {
      halt();
      paused = true;
      stage.onPlaying(false);
    },
    play: () => {
      if (touched || next === beats.length) return replay();
      halt();
      paused = false;
      stage.onPlaying(true);
      step();
    },
    replay,
    stop: halt,
    yieldToVisitor: () => {
      halt();
      touched = true;
      stage.onPlaying(false);
      if (!paused) timer = setTimeout(replay, VISITOR_IDLE_MS);
    },
  };
}
