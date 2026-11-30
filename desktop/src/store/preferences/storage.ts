import { createJSONStorage, type PersistStorage, type StorageValue } from "zustand/middleware";

import type { DesktopPrefs } from "@/lib/settingsBundle/desktopPrefs";
import type { Pin } from "@/store/pins";

import {
  isSharedPin,
  PANEL_PREFERENCE_KEYS,
  pick,
  UI_PREFERENCE_KEYS,
  VOICE_PREFERENCE_KEYS,
} from "./fields";

const OUTBOX_KEY = "wf-settings-outbox";
const CACHE_KEYS = { ui: "wf-ui", voice: "wf-voice", panels: "wf-panels", pins: "wf-pins" };
const FIELD_KEYS = {
  ui: UI_PREFERENCE_KEYS,
  voice: VOICE_PREFERENCE_KEYS,
  panels: PANEL_PREFERENCE_KEYS,
};

const sections = ["ui", "voice", "panels"] as const;
type Section = (typeof sections)[number] | "pins";

// WebView storage can be unavailable. Keep normal in-session behavior in that case.
const cache = createJSONStorage<object>(() => ({
  getItem: (name) => localStorage.getItem(name),
  setItem: (name, value) => localStorage.setItem(name, value),
  removeItem: (name) => localStorage.removeItem(name),
}))!;

function readCache(name: string): StorageValue<object> | null {
  try {
    return cache.getItem(name) as StorageValue<object> | null;
  } catch {
    return null;
  }
}

export function sameValue(left: unknown, right: unknown): boolean {
  // Map insertion order can change when the daemon serializes a response.
  const serialize = (value: unknown) =>
    JSON.stringify(value, (_key, entry: unknown) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return entry;
      return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)));
    });
  return left === right || serialize(left) === serialize(right);
}

function project(section: Section, state: object): DesktopPrefs {
  if (section === "pins") {
    const { pins } = state as { pins?: Pin[] };
    return Array.isArray(pins) ? { pins: pins.filter(isSharedPin) } : {};
  }
  return { [section]: pick(state, FIELD_KEYS[section]) };
}

let pending: DesktopPrefs = readCache(OUTBOX_KEY)?.state ?? {};
if (Array.isArray(pending.pins) && pending.pins.length) {
  const sharedPins = pending.pins.filter(isSharedPin);
  if (sharedPins.length) pending.pins = sharedPins;
  else delete pending.pins;
}
let receiving = false;
const resetBaselines: Array<(prefs: DesktopPrefs) => void> = [];
let onPending: (() => void) | undefined;
let isEnabled: () => boolean;

export function watchPreferenceWrites(
  current: DesktopPrefs,
  wake: () => void,
  enabled: () => boolean,
) {
  for (const reset of resetBaselines) reset(current);
  onPending = wake;
  isEnabled = enabled;
}

export function pendingPreferences(): DesktopPrefs {
  return pending;
}

function savePending(next: DesktopPrefs) {
  pending = next;
  try {
    if (Object.keys(pending).length) cache.setItem(OUTBOX_KEY, { state: pending });
    else cache.removeItem(OUTBOX_KEY);
  } catch {
    // The in-memory outbox remains available for this session.
  }
}

export function acknowledgePreferences(saved: DesktopPrefs) {
  const next: DesktopPrefs = {};
  for (const section of sections) {
    const remaining = Object.fromEntries(
      Object.entries(pending[section] ?? {}).filter(
        ([key, value]) => !sameValue(value, saved[section]?.[key]),
      ),
    );
    if (Object.keys(remaining).length) next[section] = remaining;
  }
  if (pending.pins && !sameValue(pending.pins, saved.pins)) next.pins = pending.pins;
  savePending(next);
}

export function receivePreferences(apply: () => void) {
  receiving = true;
  try {
    apply();
  } finally {
    receiving = false;
  }
}

export function legacyPreferences(): DesktopPrefs {
  const legacy: DesktopPrefs = {};
  for (const section of [...sections, "pins"] as const) {
    const state = readCache(CACHE_KEYS[section])?.state;
    if (state && typeof state === "object") Object.assign(legacy, project(section, state));
  }
  return legacy;
}

/** Synchronous first-paint cache with an outbox of changed shared fields. */
export function preferenceStorage<T extends object>(section: Section): PersistStorage<T> {
  let previous: DesktopPrefs = {};
  let version: number | undefined;
  resetBaselines.push((prefs) => {
    previous = section === "pins" ? project(section, prefs) : { [section]: prefs[section] };
  });
  return {
    getItem(name) {
      const stored = readCache(name);
      const state = stored?.state;
      previous = state && typeof state === "object" ? project(section, state) : {};
      version = stored?.version;
      return stored as StorageValue<T> | null;
    },
    setItem(name, value) {
      try {
        cache.setItem(name, value);
      } catch {
        // The store and daemon sync can still run without a first-paint cache.
      }
      const next = project(section, value.state);
      const before = previous;
      previous = next;
      // Zustand writes during a version migration. The migrated cache will
      // be picked up by the one-time seed, without overwriting daemon values.
      const versionChanged = version !== undefined && version !== value.version;
      version = value.version;
      if (receiving || versionChanged || !onPending || !isEnabled()) return;
      if (section === "pins") {
        const pins = next.pins;
        if (pins && !sameValue(pins, before.pins ?? [])) {
          savePending({ ...pending, pins });
          onPending();
        }
        return;
      }
      const changed = Object.fromEntries(
        Object.entries(next[section] ?? {}).filter(
          ([key, entry]) => !sameValue(entry, before[section]?.[key]),
        ),
      );
      if (Object.keys(changed).length) {
        savePending({ ...pending, [section]: { ...pending[section], ...changed } });
        onPending();
      }
    },
    removeItem(name) {
      try {
        cache.removeItem(name);
      } catch {
        // The cache is optional.
      }
    },
  };
}
