import { usePanelLayout } from "@/store/panelLayout";
import { type Pin, pinKey, usePins } from "@/store/pins";
import {
  PANEL_PREFERENCE_KEYS,
  pick,
  UI_PREFERENCE_KEYS,
  VOICE_PREFERENCE_KEYS,
} from "@/store/preferences/fields";
import { useUi } from "@/store/ui";
import { useVoice } from "@/store/voice";

const NULLABLE = new Set<string>(["prAssistantAgentId", "textGenAgentId", "textGenModel"]);

export interface DesktopPrefs {
  ui?: Record<string, unknown>;
  voice?: Record<string, unknown>;
  panels?: Record<string, unknown>;
  pins?: Pin[];
}

/** How ids from the exporting machine map onto this one; `null` drops a reference. */
export interface IdRemap {
  project: (name: string) => string | null;
  space: (id: string) => string | null;
  smith: (id: string) => string | null;
}

/**
 * Read the allowlisted preferences out of the persisted desktop stores.
 * @returns the desktop half of a settings bundle
 */
export function collectDesktopPrefs(): DesktopPrefs {
  return {
    ui: pick(useUi.getState(), UI_PREFERENCE_KEYS),
    voice: pick(useVoice.getState(), VOICE_PREFERENCE_KEYS),
    panels: pick(usePanelLayout.getState(), PANEL_PREFERENCE_KEYS),
    pins: usePins.getState().pins.filter((pin) => pin.kind !== "task"),
  };
}

function compatible(key: string, current: unknown, next: unknown): boolean {
  if (next === null) return current === null || NULLABLE.has(key);
  if (current === null) return NULLABLE.has(key) && typeof next === "string";
  if (Array.isArray(current)) return Array.isArray(next);
  return typeof current === typeof next;
}

/**
 * The bundle's values for `keys` that fit the shape this version stores.
 * @param current the store's state
 * @param incoming the bundle's section
 * @param keys the allowlist
 * @returns only the fields that would be written
 */
export function acceptedFields(
  current: object,
  incoming: Record<string, unknown> | undefined,
  keys: readonly string[],
): Record<string, unknown> {
  if (!incoming) return {};
  const state = current as Record<string, unknown>;
  const accepted: Record<string, unknown> = {};
  for (const key of keys) {
    if (!(key in incoming) || !compatible(key, state[key], incoming[key])) continue;
    const value = incoming[key];
    const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
    accepted[key] = isObject ? { ...(state[key] as object), ...(value as object) } : value;
  }
  return accepted;
}

/**
 * Pins from the bundle, re-pointed at this machine's ids, without duplicates.
 * Task pins are dropped: tasks are not exported, so their ids point at nothing here.
 * @param local pins already on the rail
 * @param incoming the bundle's pins
 * @param remap id translation
 * @returns the merged rail, local order first
 */
export function mergePins(local: Pin[], incoming: Pin[] | undefined, remap: IdRemap): Pin[] {
  const merged = [...local];
  const seen = new Set(local.map(pinKey));
  for (const pin of Array.isArray(incoming) ? incoming : []) {
    if (typeof pin?.id !== "string" || typeof pin.kind !== "string" || pin.kind === "task") {
      continue;
    }
    const id =
      pin.kind === "project"
        ? remap.project(pin.id)
        : pin.kind === "space"
          ? remap.space(pin.id)
          : pin.kind === "smith"
            ? remap.smith(pin.id)
            : pin.id;
    if (!id) continue;
    const next = { ...pin, id } as Pin;
    if (seen.has(pinKey(next))) continue;
    seen.add(pinKey(next));
    merged.push(next);
  }
  return merged;
}

/**
 * Write the bundle's preferences into the persisted stores. The caller reloads
 * the app afterwards so every view starts from them.
 * @param prefs the bundle's desktop section
 * @param remap id translation for pins
 */
export function applyDesktopPrefs(prefs: DesktopPrefs, remap: IdRemap): void {
  useUi.setState(acceptedFields(useUi.getState(), prefs.ui, UI_PREFERENCE_KEYS));
  const ui = useUi.getState();
  ui.setFontSize(ui.fontSize);
  ui.setMonoFontSize(ui.monoFontSize);
  ui.setSidebarOpacity(ui.sidebarOpacity);
  ui.setBlurRadius(ui.blurRadius);
  ui.setSidebarWidth(ui.sidebarWidth);
  useVoice.setState(acceptedFields(useVoice.getState(), prefs.voice, VOICE_PREFERENCE_KEYS));
  usePanelLayout.setState(
    acceptedFields(usePanelLayout.getState(), prefs.panels, PANEL_PREFERENCE_KEYS),
  );
  usePins.setState({ pins: mergePins(usePins.getState().pins, prefs.pins, remap) });
}
