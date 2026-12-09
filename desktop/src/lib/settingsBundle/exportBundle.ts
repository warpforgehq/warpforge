import type {
  AgentConfig,
  Automation,
  KeepAwakeSettings,
  Memory,
  ProjectInfo,
  Smith,
  SmithDetail,
  Space,
} from "@/protocol";

import type { DesktopPrefs } from "./desktopPrefs";
import { stripInlineEnv, stripSecrets } from "./secrets";
import {
  type BundleAutomation,
  type BundleMemory,
  type BundleSmith,
  SETTINGS_BUNDLE_KIND,
  SETTINGS_BUNDLE_SCHEMA_VERSION,
  type SettingsBundle,
} from "./types";

/** Everything an export reads, already fetched. */
export interface ExportSources {
  desktop: DesktopPrefs;
  agents: AgentConfig[];
  projects: ProjectInfo[];
  spaces: Space[];
  automations: Automation[];
  smiths: SmithDetail[];
  /** `undefined` leaves memory out of the bundle. */
  memory?: Memory[];
  keepAwake?: KeepAwakeSettings;
  now?: Date;
}

/** The daemon calls an export needs. */
export interface ExportClient {
  listAutomations(): Promise<Automation[]>;
  listSmiths(): Promise<Smith[]>;
  getSmith(id: string): Promise<SmithDetail>;
  listMemories(params: { limit?: number; offset?: number }): Promise<Memory[]>;
  keepAwakeSettings(): Promise<KeepAwakeSettings>;
}

export function toBundleAutomation(automation: Automation): BundleAutomation {
  return {
    project: automation.project,
    name: automation.name,
    prompt: automation.prompt,
    agent: automation.agent,
    model: automation.model ?? null,
    configOverrides: automation.configOverrides ?? {},
    trigger: automation.trigger,
    timezone: automation.timezone,
    precheck: automation.precheck ?? null,
    enabled: automation.enabled,
    missedRunGraceMinutes: automation.missedRunGraceMinutes,
    reuseSession: automation.reuseSession,
    worktree: automation.worktree,
    worktreeBase: automation.worktreeBase ?? null,
  };
}

export function toBundleSmith({ smith, soul, charter }: SmithDetail): BundleSmith {
  return {
    id: smith.id,
    name: smith.name,
    homeProject: smith.homeProject,
    allowedProjects: smith.allowedProjects,
    agent: smith.agent,
    ...(smith.model ? { model: smith.model } : {}),
    soul,
    charter,
    permissions: smith.permissions,
    budget: smith.budget,
    ...(smith.color === undefined ? {} : { color: smith.color }),
  };
}

function toBundleMemory(memory: Memory): BundleMemory | null {
  if (memory.supersededBy) return null;
  const tags = Array.isArray(memory.tags) ? memory.tags : [];
  if (memory.scope === "global") {
    return { scope: "global", kind: memory.kind, content: memory.content, tags };
  }
  const projectId = memory.projectId ?? memory.scope.match(/^project:(.+)$/)?.[1];
  if (!projectId) return null;
  return { scope: "project", projectId, kind: memory.kind, content: memory.content, tags };
}

/**
 * Assemble a settings bundle. Every section is copied field by field from an
 * allowlist, then passed through `stripSecrets` as a second guard.
 * @param sources the current state of each section
 * @returns the bundle to write
 */
export function buildBundle(sources: ExportSources): SettingsBundle {
  const bundle: SettingsBundle = {
    kind: SETTINGS_BUNDLE_KIND,
    schemaVersion: SETTINGS_BUNDLE_SCHEMA_VERSION,
    exportedAt: (sources.now ?? new Date()).toISOString(),
    desktop: {
      ...sources.desktop,
      pins: sources.desktop.pins?.filter((pin) => pin.kind !== "task"),
    },
    agents: sources.agents.map((agent) => ({
      id: agent.id,
      displayName: agent.displayName,
      acpCommand: stripInlineEnv(agent.acpCommand),
      enabled: agent.enabled,
      models: agent.models,
      ...(agent.lastModel ? { lastModel: agent.lastModel } : {}),
    })),
    projects: sources.projects.map((project) => ({ name: project.name, path: project.path })),
    spaces: sources.spaces.map((space) => ({
      id: space.id,
      name: space.name,
      members: space.members,
    })),
    automations: sources.automations.map(toBundleAutomation),
    smiths: sources.smiths.map(toBundleSmith),
    ...(sources.memory
      ? {
          memory: sources.memory
            .map(toBundleMemory)
            .filter((entry): entry is BundleMemory => entry !== null),
        }
      : {}),
    ...(sources.keepAwake ? { keepAwake: { enabled: sources.keepAwake.enabled } } : {}),
  };
  return stripSecrets(bundle);
}

const MEMORY_PAGE = 500;
const MEMORY_MAX_PAGES = 200;

/**
 * Every global and project memory the daemon lists, page by page.
 * @param client the daemon
 * @returns all entries
 */
export async function listAllMemories(client: Pick<ExportClient, "listMemories">) {
  const all: Memory[] = [];
  for (let page = 0; page < MEMORY_MAX_PAGES; page++) {
    const batch = await client.listMemories({ limit: MEMORY_PAGE, offset: page * MEMORY_PAGE });
    all.push(...batch);
    if (batch.length < MEMORY_PAGE) break;
  }
  return all;
}

/**
 * Fetch the daemon-owned sections and build the bundle.
 * @param client the daemon
 * @param snapshot the agents, projects and spaces already in the app's snapshot
 * @param desktop the desktop preferences
 * @param includeMemory whether to add memory entries
 * @returns the bundle
 */
export async function gatherBundle(
  client: ExportClient,
  snapshot: { agents?: AgentConfig[]; projects: ProjectInfo[]; spaces?: Space[] },
  desktop: DesktopPrefs,
  includeMemory: boolean,
): Promise<SettingsBundle> {
  const [automations, smiths, memory, keepAwake] = await Promise.all([
    client.listAutomations(),
    client.listSmiths().then((list) => Promise.all(list.map((smith) => client.getSmith(smith.id)))),
    includeMemory ? listAllMemories(client) : Promise.resolve(undefined),
    client.keepAwakeSettings(),
  ]);
  return buildBundle({
    desktop,
    agents: snapshot.agents ?? [],
    projects: snapshot.projects,
    spaces: snapshot.spaces ?? [],
    automations,
    smiths,
    memory,
    keepAwake,
  });
}

/**
 * The file name an export is offered under.
 * @param now the export time
 * @returns e.g. `warpforge-settings-2026-11-29.json`
 */
export function bundleFileName(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `warpforge-settings-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}
