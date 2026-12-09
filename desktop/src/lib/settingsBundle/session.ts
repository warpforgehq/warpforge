import { invoke } from "@tauri-apps/api/core";

import { daemon } from "@/daemon";
import { IS_MAC, IS_TAURI } from "@/lib/platform";
import { flushDesktopPreferences } from "@/store/preferences/sync";

import { applyImport } from "./apply";
import { applyDesktopPrefs, collectDesktopPrefs } from "./desktopPrefs";
import { bundleFileName, gatherBundle, listAllMemories } from "./exportBundle";
import { bundlePaths, type ImportPlan, type LocalState } from "./plan";
import { parseBundle, type SettingsBundle } from "./types";

/**
 * Build a bundle from this machine and offer to save it.
 * @param includeMemory whether memory entries go in
 * @returns where it was saved, or null when the user cancelled
 */
export async function exportSettings(includeMemory: boolean): Promise<string | null> {
  await flushDesktopPreferences();
  const { snapshot } = daemon.getState();
  const bundle = await gatherBundle(daemon, snapshot, collectDesktopPrefs(), includeMemory);
  const contents = `${JSON.stringify(bundle, null, 2)}\n`;
  const fileName = bundleFileName();
  if (IS_TAURI) {
    return invoke<string | null>("save_settings_bundle", { fileName, contents });
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(link.href);
  return fileName;
}

/** A parsed bundle with what the preview compares it against. */
export interface PendingImport {
  bundle: SettingsBundle;
  local: LocalState;
  /** Folders from the bundle that exist on this machine. */
  existing: Set<string>;
}

/**
 * Read a bundle file and load this machine's state for the preview.
 * @param text the file's contents
 * @returns the bundle and the state to plan against
 * @throws BundleError when the file is not a bundle this version reads
 */
export async function prepareImport(text: string): Promise<PendingImport> {
  const bundle = parseBundle(text);
  await flushDesktopPreferences();
  const { snapshot } = daemon.getState();
  const paths = bundlePaths(bundle);
  const [automations, smiths, memory, keepAwake, found] = await Promise.all([
    daemon.listAutomations(),
    daemon.listSmiths().then((list) => Promise.all(list.map((smith) => daemon.getSmith(smith.id)))),
    bundle.memory ? listAllMemories(daemon) : Promise.resolve(undefined),
    bundle.keepAwake && IS_MAC ? daemon.keepAwakeSettings() : Promise.resolve(undefined),
    IS_TAURI
      ? invoke<boolean[]>("directories_exist", { paths })
      : Promise.resolve(paths.map(() => true)),
  ]);
  return {
    bundle,
    local: {
      desktop: collectDesktopPrefs(),
      agents: snapshot.agents ?? [],
      projects: snapshot.projects,
      spaces: snapshot.spaces ?? [],
      automations,
      smiths,
      memory,
      keepAwake,
    },
    existing: new Set(paths.filter((_, index) => found[index])),
  };
}

/**
 * Apply a confirmed import: daemon-owned data through the daemon, then the
 * desktop stores. The caller reloads the app afterwards.
 * @param pending the prepared import
 * @param plan the plan the user confirmed
 * @returns steps that failed
 */
export async function runImport(pending: PendingImport, plan: ImportPlan): Promise<string[]> {
  const result = await applyImport(pending.bundle, plan, pending.local, daemon);
  try {
    await flushDesktopPreferences();
    applyDesktopPrefs(pending.bundle.desktop, result.remap);
    await flushDesktopPreferences();
  } catch (error) {
    result.warnings.push(
      `Desktop preferences: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return result.warnings;
}
