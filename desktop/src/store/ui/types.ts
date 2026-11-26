import type { StateCreator } from "zustand";

import type { EditHunk } from "../../protocol";
import type { DevicePreferences } from "./devicePreferences";
import type { LayoutState } from "./layout";
import type { NavState } from "./nav";
import type { ProjectNavState } from "./projectNav";
import type { ReleaseNotesState } from "./releaseNotes";
import type { SettingsState } from "./settings";

/**
 * Client-side UI state (view, panel toggles, prefs) — persisted to localStorage.
 * The server-data store is `daemon/` (useSyncExternalStore); this owns UI only.
 */

/** A destination the nav can address. */
export type GlobalView = "start" | "inbox" | "automations" | "memory" | "team";
/** What the rail has picked. Tasks also owns the sidebar for the start view. */
export type SidebarMode = "tasks" | Exclude<GlobalView, "memory" | "start">;
/** What the Smiths (Team) main area shows. */
export type TeamSelection =
  | { kind: "conversation"; key: string }
  | { kind: "teammate"; id: string; tab?: "chat" | "work" | "settings" };
/** "project" is a subject, not a nav destination: it is reached by selecting a
 *  project in the sidebar tree, never from the rail’s modes. */
export type View = GlobalView | "project";
/** Page shown in Settings; the sidebar panel lists them while Settings are open. */
export type SettingsPage =
  | "appearance"
  | "notifications"
  | "agents"
  | "integrations"
  | "spaces"
  | "tasks"
  | "memory"
  | "voice"
  | "advanced";
export type DiffView = "unified" | "split";
export type RightPanel = "changes" | "files" | "subtasks" | null;
export type RepositoryOperation = { taskId: string; kind: "pull" | "push" };

/** Center-pane workspace surface. Exactly one is active per task at a time. */
export type TaskSurface =
  | "files"
  | "pull-request"
  | "diff"
  | "keepers"
  | "runtime"
  | "terminal"
  | "browser"
  | "pipeline";
export const DEFAULT_TASK_SURFACE: TaskSurface = "diff";

/** Project-page surface. */
export type ProjectSurface =
  | "backlog"
  | "pulls"
  | "files"
  | "runtime"
  | "terminal"
  | "worktrees"
  | "config";
export const DEFAULT_PROJECT_SURFACE: ProjectSurface = "backlog";

/** Transient intent to open a task already showing a specific file/diff. */
export type TaskOpenNav =
  | { surface: "files"; path: string; line?: number; column?: number }
  | { surface: "diff"; path: string; hunks?: EditHunk[] };

/** Glass tint of the chrome surfaces — 1 is opaque, below this the app is unreadable. */
export const SIDEBAR_OPACITY_MIN = 0.6;
export const SIDEBAR_OPACITY_MAX = 1;
export const SIDEBAR_OPACITY_DEFAULT = 0.85;

/** Native background blur radius. Higher costs more to composite. */
export const BLUR_RADIUS_MIN = 1;
export const BLUR_RADIUS_MAX = 64;
export const BLUR_RADIUS_DEFAULT = 24;

export const SIDEBAR_WIDTH_DEFAULT = 340;
export const SIDEBAR_WIDTH_MIN = 260;
export const SIDEBAR_WIDTH_MAX = 480;

export function clampSidebarWidth(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(v)));
}

export interface UiState
  extends
    NavState,
    ProjectNavState,
    LayoutState,
    SettingsState,
    DevicePreferences,
    ReleaseNotesState {}

export type UiSlice<T> = StateCreator<UiState, [["zustand/persist", unknown]], [], T>;
