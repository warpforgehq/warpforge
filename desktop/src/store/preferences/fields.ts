import type { Pin } from "@/store/pins";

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

// Projects and their #general channels have name-based keys; other pin IDs are local.
export function isSharedPin(pin: Pin): boolean {
  return (
    typeof pin?.id === "string" &&
    ((pin.kind === "project" && pin.id.length > 0) ||
      (pin.kind === "channel" && pin.id.endsWith("::team") && typeof pin.name === "string"))
  );
}

export function pick(state: object, keys: readonly string[]): Record<string, unknown> {
  const source = state as Record<string, unknown>;
  return Object.fromEntries(keys.filter((key) => key in source).map((key) => [key, source[key]]));
}
