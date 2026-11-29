import { usePanelLayout } from "@/store/panelLayout";
import { type Pin, pinKey, usePins } from "@/store/pins";
import { useTabs } from "@/store/tabs";
import { useUi } from "@/store/ui";
import { useVoice } from "@/store/voice";

/** Persisted UI fields that are the user's preferences. Navigation, caches and ids are left out. */
export const UI_PREFERENCE_KEYS = [
  "theme",
  "fontSize",
  "monoFontSize",
  "prAssistantAgentId",
  "prAssistantModelByAgent",
  "textGenAgentId",
  "textGenModel",
  "autoNameTasks",
  "newTaskWorktree",
  "branchWorktree",
  "newWorkItemExpanded",
  "theoMod",
  "projectSections",
  "transparentWindow",
  "sidebarOpacity",
  "blurRadius",
  "bodyGlass",
  "lspEnabled",
  "notifications",
  "confirmations",
  "pickers",
  "sidebarWidth",
  "sidebarCollapsed",
  "filesPanelCollapsed",
  "explorerShowIgnored",
  "runtimeSidebarCollapsed",
  "diffPanelCollapsed",
] as const;

/** The input device is left out: device names belong to one machine. */
export const VOICE_PREFERENCE_KEYS = [
  "model",
  "language",
  "languages",
  "projectWords",
  "customWords",
  "keepRecording",
] as const;

export const PANEL_PREFERENCE_KEYS = ["panelSizes", "chatOnRight"] as const;

const NULLABLE = new Set<string>(["prAssistantAgentId", "textGenAgentId", "textGenModel"]);

export interface DesktopPrefs {
  ui?: Record<string, unknown>;
  voice?: Record<string, unknown>;
  panels?: Record<string, unknown>;
  pins?: Pin[];
  tabs?: { open?: string[]; pinned?: string[] };
}

/** How ids from the exporting machine map onto this one; `null` drops a reference. */
export interface IdRemap {
  project: (name: string) => string | null;
  space: (id: string) => string | null;
  smith: (id: string) => string | null;
}

function pick(state: object, keys: readonly string[]): Record<string, unknown> {
  const source = state as Record<string, unknown>;
  return Object.fromEntries(keys.filter((key) => key in source).map((key) => [key, source[key]]));
}

/**
 * Read the allowlisted preferences out of the persisted desktop stores.
 * @returns the desktop half of a settings bundle
 */
export function collectDesktopPrefs(): DesktopPrefs {
  const tabs = useTabs.getState();
  return {
    ui: pick(useUi.getState(), UI_PREFERENCE_KEYS),
    voice: pick(useVoice.getState(), VOICE_PREFERENCE_KEYS),
    panels: pick(usePanelLayout.getState(), PANEL_PREFERENCE_KEYS),
    pins: usePins.getState().pins,
    tabs: { open: tabs.open, pinned: tabs.pinned },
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
 * @param local pins already on the rail
 * @param incoming the bundle's pins
 * @param remap id translation
 * @returns the merged rail, local order first
 */
export function mergePins(local: Pin[], incoming: Pin[] | undefined, remap: IdRemap): Pin[] {
  const merged = [...local];
  const seen = new Set(local.map(pinKey));
  for (const pin of Array.isArray(incoming) ? incoming : []) {
    if (typeof pin?.id !== "string" || typeof pin.kind !== "string") continue;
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

function union(...lists: (string[] | undefined)[]): string[] {
  return [...new Set(lists.flatMap((list) => (Array.isArray(list) ? list : [])))];
}

/**
 * Merge the bundle's tab strip into this one; pinned tabs stay first.
 * @param local the current tabs
 * @param incoming the bundle's tabs
 * @returns the merged strip
 */
export function mergeTabs(
  local: { open: string[]; pinned: string[] },
  incoming: DesktopPrefs["tabs"],
): { open: string[]; pinned: string[] } {
  const pinned = union(local.pinned, incoming?.pinned);
  return { pinned, open: union(pinned, local.open, incoming?.open) };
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
  useTabs.setState(mergeTabs(useTabs.getState(), prefs.tabs));
}
