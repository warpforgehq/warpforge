import type { DaemonClient } from "@/daemon";
import {
  acceptedFields,
  collectDesktopPrefs,
  type DesktopPrefs,
} from "@/lib/settingsBundle/desktopPrefs";
import { clampPanelSize, type PanelKey, usePanelLayout } from "@/store/panelLayout";
import { type Pin, pinKey, usePins } from "@/store/pins";
import { useUi } from "@/store/ui";
import { useVoice } from "@/store/voice";

import {
  isSharedPin,
  PANEL_PREFERENCE_KEYS,
  pick,
  UI_PREFERENCE_KEYS,
  VOICE_PREFERENCE_KEYS,
} from "./fields";
import {
  acknowledgePreferences,
  legacyPreferences,
  pendingPreferences,
  receivePreferences,
  sameValue,
  watchPreferenceWrites,
} from "./storage";

type SettingsClient = Pick<
  DaemonClient,
  | "getState"
  | "subscribe"
  | "subscribeEvents"
  | "getDesktopSettings"
  | "patchDesktopSettings"
  | "subscribeDesktopSettings"
  | "usesDemoSettings"
>;

function overlayPins(local: Pin[], shared: Pin[]): Pin[] {
  const byKey = new Map(shared.filter(isSharedPin).map((pin) => [pinKey(pin), pin]));
  const ordered = [...byKey.values()];
  // Keep machine-local pins in their slots while updating the shared pin order.
  const merged = local.flatMap((pin) => (isSharedPin(pin) ? ordered.splice(0, 1) : [pin]));
  return [...merged, ...ordered];
}

function applySnapshot(snapshot: DesktopPrefs) {
  receivePreferences(() => {
    const ui = useUi.getInitialState();
    const nextUi = {
      ...pick(ui, UI_PREFERENCE_KEYS),
      ...acceptedFields(ui, snapshot.ui, UI_PREFERENCE_KEYS),
    };
    if (!sameValue(nextUi, pick(useUi.getState(), UI_PREFERENCE_KEYS))) {
      useUi.setState(nextUi);
      const current = useUi.getState();
      current.setFontSize(current.fontSize);
      current.setMonoFontSize(current.monoFontSize);
      current.setSidebarOpacity(current.sidebarOpacity);
      current.setBlurRadius(current.blurRadius);
      current.setSidebarWidth(current.sidebarWidth);
    }

    const voice = useVoice.getInitialState();
    const nextVoice = {
      ...pick(voice, VOICE_PREFERENCE_KEYS),
      ...acceptedFields(voice, snapshot.voice, VOICE_PREFERENCE_KEYS),
    };
    if (!sameValue(nextVoice, pick(useVoice.getState(), VOICE_PREFERENCE_KEYS))) {
      useVoice.setState(nextVoice);
    }

    const panels = usePanelLayout.getInitialState();
    const nextPanels = {
      ...panels,
      ...acceptedFields(panels, snapshot.panels, PANEL_PREFERENCE_KEYS),
    };
    const panelSizes = Object.fromEntries(
      Object.entries(nextPanels.panelSizes).map(([key, value]) => [
        key,
        clampPanelSize(key as PanelKey, value),
      ]),
    );
    const layout = { chatOnRight: nextPanels.chatOnRight, panelSizes };
    if (!sameValue(layout, pick(usePanelLayout.getState(), PANEL_PREFERENCE_KEYS))) {
      usePanelLayout.setState(layout);
    }

    const local = usePins.getState().pins;
    const pins = overlayPins(local, snapshot.pins ?? []);
    if (!sameValue(pins, local)) usePins.setState({ pins });
  });
}

let flush: () => Promise<void> = () => Promise.reject(new Error("Desktop settings are connecting"));

export function flushDesktopPreferences(): Promise<void> {
  return flush();
}

/** Install before the first render to track edits made before the daemon connects. */
export function prepareDesktopPreferences(): (client: SettingsClient) => void {
  const legacy = legacyPreferences();
  let client: SettingsClient | undefined;
  let subscribed = false;
  let seeded = false;
  let requested = false;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delay = 100) => {
    if (timer !== undefined || client?.getState().connection !== "connected") return;
    timer = setTimeout(() => {
      timer = undefined;
      void flushDesktopPreferences().catch(() => schedule(2_000));
    }, delay);
  };

  async function reconcile(daemon: SettingsClient) {
    if (!subscribed) {
      await daemon.subscribeDesktopSettings();
      subscribed = true;
    }
    if (!seeded) {
      await daemon.patchDesktopSettings(legacy, true);
      seeded = true;
    }
    const pending = pendingPreferences();
    if (Object.keys(pending).length) {
      await daemon.patchDesktopSettings(pending);
      acknowledgePreferences(pending);
    }
    const snapshot = await daemon.getDesktopSettings();
    // A newer edit may have arrived while awaiting a reply. Save it before
    // applying the daemon's state so the UI cannot roll back during a drag.
    if (Object.keys(pendingPreferences()).length) requested = true;
    else applySnapshot(snapshot);
  }

  flush = () => {
    if (client?.usesDemoSettings) return Promise.resolve();
    if (!client) return Promise.reject(new Error("Desktop settings are connecting"));
    const daemon = client;
    requested = true;
    running ??= (async () => {
      while (requested) {
        requested = false;
        // Keep reads and writes ordered while local edits or events arrive.
        // eslint-disable-next-line eslint/no-await-in-loop
        await reconcile(daemon);
      }
    })().finally(() => {
      running = undefined;
    });
    return running;
  };

  watchPreferenceWrites(
    collectDesktopPrefs(),
    () => schedule(),
    () => !client?.usesDemoSettings,
  );
  return (daemon) => {
    client = daemon;
    daemon.subscribe(() => {
      if (daemon.getState().connection !== "connected") subscribed = false;
      else if (!subscribed) schedule(0);
    });
    daemon.subscribeEvents((event) => {
      // A settings notification is independent of the app's state subscription.
      if (event.event === "settings.changed") schedule();
    });
    schedule(0);
  };
}
