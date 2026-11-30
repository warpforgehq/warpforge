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

export function pick(state: object, keys: readonly string[]): Record<string, unknown> {
  const source = state as Record<string, unknown>;
  return Object.fromEntries(keys.filter((key) => key in source).map((key) => [key, source[key]]));
}
