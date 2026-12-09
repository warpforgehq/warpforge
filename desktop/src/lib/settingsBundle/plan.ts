import type {
  AgentConfig,
  Automation,
  KeepAwakeSettings,
  Memory,
  ProjectInfo,
  SmithDetail,
  Space,
  SpaceMember,
} from "@/protocol";
import {
  PANEL_PREFERENCE_KEYS,
  UI_PREFERENCE_KEYS,
  VOICE_PREFERENCE_KEYS,
} from "@/store/preferences/fields";

import { acceptedFields, type DesktopPrefs, mergePins } from "./desktopPrefs";
import { toBundleAutomation, toBundleSmith } from "./exportBundle";
import type { BundleMemory, BundleSmith, SettingsBundle } from "./types";

/** This machine's state, as the import compares against it. */
export interface LocalState {
  desktop: DesktopPrefs;
  agents: AgentConfig[];
  projects: Pick<ProjectInfo, "name" | "path">[];
  spaces: Space[];
  automations: Automation[];
  smiths: SmithDetail[];
  memory?: Memory[];
  /** Absent where keep-awake does not apply, so the import leaves it alone. */
  keepAwake?: KeepAwakeSettings;
}

/** Per bundle project name: a folder on this machine, or `null` to skip it. */
export type ProjectChoices = Record<string, string | null>;

export type PlanSection =
  | "projects"
  | "spaces"
  | "agents"
  | "automations"
  | "smiths"
  | "memory"
  | "preferences";

export type PlanAction = "add" | "replace" | "merge" | "unchanged" | "skip";

export interface PlanItem {
  section: PlanSection;
  label: string;
  action: PlanAction;
  detail?: string;
}

/** A bundle project whose folder is not on this machine. */
export interface MissingProject {
  name: string;
  path: string;
  /** The folder picked instead; `null` or absent means it is skipped. */
  choice: string | null;
}

export interface ImportPlan {
  items: PlanItem[];
  missing: MissingProject[];
  /** Bundle project name → the project it becomes here, or `null` when skipped. */
  projectMap: Record<string, string | null>;
  /** Bundle project name → folder to register, for projects that are added. */
  projectsToAdd: Record<string, string>;
  spaceMembers: Record<string, SpaceMember[]>;
  memoryToAdd: BundleMemory[];
  /** The keep-awake value to set, or absent to leave it alone. */
  keepAwake?: boolean;
}

/**
 * JSON with object keys sorted, so equal values compare equal.
 * @param value any JSON value
 * @returns a canonical string
 */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
      : entry,
  );
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function memberKey(member: SpaceMember): string {
  return member.kind === "project" ? `project:${member.name}` : `folder:${member.path}`;
}

/**
 * A smith from the bundle with its projects renamed for this machine.
 * @param smith the bundle's Smith
 * @param projectMap bundle project → local project
 * @returns the Smith to create, or null when its home project is skipped
 */
export function mappedSmith(
  smith: BundleSmith,
  projectMap: Record<string, string | null>,
): BundleSmith | null {
  const map = (name: string) => (name in projectMap ? projectMap[name] : name);
  const home = map(smith.homeProject);
  if (!home) return null;
  const allowed = smith.allowedProjects.map(map).filter((name): name is string => !!name);
  return { ...smith, homeProject: home, allowedProjects: [...new Set([home, ...allowed])] };
}

function planProjects(
  bundle: SettingsBundle,
  local: LocalState,
  exists: (path: string) => boolean,
  choices: ProjectChoices,
  plan: ImportPlan,
) {
  for (const project of bundle.projects) {
    const byName = local.projects.find((entry) => entry.name === project.name);
    if (byName) {
      plan.projectMap[project.name] = byName.name;
      plan.items.push({
        section: "projects",
        label: project.name,
        action: "unchanged",
        detail: byName.path === project.path ? undefined : `Keeps this Mac's folder ${byName.path}`,
      });
      continue;
    }
    const folderMissing = !exists(project.path);
    const choice = choices[project.name];
    if (folderMissing)
      plan.missing.push({ name: project.name, path: project.path, choice: choice ?? null });
    const path = choice === undefined && !folderMissing ? project.path : choice;
    const byPath = path ? local.projects.find((entry) => entry.path === path) : undefined;
    if (!path) {
      plan.projectMap[project.name] = null;
      plan.items.push({
        section: "projects",
        label: project.name,
        action: "skip",
        detail:
          folderMissing && choice === undefined ? `Folder not found: ${project.path}` : "Skipped",
      });
    } else if (byPath) {
      plan.projectMap[project.name] = byPath.name;
      plan.items.push({
        section: "projects",
        label: project.name,
        action: "unchanged",
        detail: `Already registered as ${byPath.name}`,
      });
    } else {
      plan.projectMap[project.name] = project.name;
      plan.projectsToAdd[project.name] = path;
      plan.items.push({ section: "projects", label: project.name, action: "add", detail: path });
    }
  }
}

function planSpaces(
  bundle: SettingsBundle,
  local: LocalState,
  exists: (path: string) => boolean,
  plan: ImportPlan,
) {
  for (const space of bundle.spaces) {
    const members = space.members.flatMap((member): SpaceMember[] => {
      if (member.kind === "folder") return exists(member.path) ? [member] : [];
      const name = member.name in plan.projectMap ? plan.projectMap[member.name] : member.name;
      return name ? [{ kind: "project", name }] : [];
    });
    const dropped = space.members.length - members.length;
    const note = dropped ? `, ${dropped} not on this Mac` : "";
    const existing = local.spaces.find((entry) => sameName(entry.name, space.name));
    const have = new Set(existing?.members.map(memberKey));
    const added = members.filter((member) => !have.has(memberKey(member)));
    plan.spaceMembers[space.id] = added;
    plan.items.push(
      !existing
        ? {
            section: "spaces",
            label: space.name,
            action: "add",
            detail: `${members.length} members${note}`,
          }
        : {
            section: "spaces",
            label: space.name,
            action: added.length ? "merge" : "unchanged",
            detail: added.length ? `Adds ${added.length} members${note}` : undefined,
          },
    );
  }
}

function planDaemonSections(bundle: SettingsBundle, local: LocalState, plan: ImportPlan) {
  const agentFields = (agent: Pick<AgentConfig, "displayName" | "enabled" | "lastModel">) =>
    canonical([agent.displayName, agent.enabled, agent.lastModel ?? null]);
  for (const agent of bundle.agents) {
    const existing = local.agents.find((entry) => entry.id === agent.id);
    const action = !existing
      ? "add"
      : agentFields(existing) === agentFields(agent)
        ? "unchanged"
        : "replace";
    plan.items.push({ section: "agents", label: agent.displayName || agent.id, action });
  }
  for (const automation of bundle.automations) {
    const project =
      automation.project in plan.projectMap
        ? plan.projectMap[automation.project]
        : automation.project;
    const label = `${automation.name} (${automation.project})`;
    if (!project) {
      plan.items.push({
        section: "automations",
        label,
        action: "skip",
        detail: "Its project is skipped",
      });
      continue;
    }
    const existing = local.automations.find(
      (entry) => entry.project === project && entry.name === automation.name,
    );
    const same =
      existing && canonical(toBundleAutomation(existing)) === canonical({ ...automation, project });
    plan.items.push({
      section: "automations",
      label,
      action: !existing ? "add" : same ? "unchanged" : "replace",
    });
  }
  for (const smith of bundle.smiths) {
    const mapped = mappedSmith(smith, plan.projectMap);
    if (!mapped) {
      plan.items.push({
        section: "smiths",
        label: smith.name,
        action: "skip",
        detail: "Its home project is skipped",
      });
      continue;
    }
    const existing = local.smiths.find((entry) => sameName(entry.smith.name, smith.name));
    const strip = ({ id: _id, ...rest }: BundleSmith) => canonical(rest);
    const same = existing && strip(toBundleSmith(existing)) === strip(mapped);
    plan.items.push({
      section: "smiths",
      label: smith.name,
      action: !existing ? "add" : same ? "unchanged" : "replace",
    });
  }
}

function planMemory(bundle: SettingsBundle, local: LocalState, plan: ImportPlan) {
  if (!bundle.memory) return;
  const key = (scope: string, content: string) => `${scope}\u0000${content.trim()}`;
  const seen = new Set(
    (local.memory ?? []).map((entry) =>
      key(
        entry.scope === "global" ? "global" : `project:${entry.projectId ?? entry.scope.slice(8)}`,
        entry.content,
      ),
    ),
  );
  let skipped = 0;
  for (const entry of bundle.memory) {
    let projectId = entry.projectId;
    if (entry.scope === "project" && projectId && projectId in plan.projectMap) {
      projectId = plan.projectMap[projectId] ?? undefined;
      if (!projectId) {
        skipped++;
        continue;
      }
    }
    const scope = entry.scope === "global" ? "global" : `project:${projectId}`;
    if (seen.has(key(scope, entry.content))) continue;
    seen.add(key(scope, entry.content));
    plan.memoryToAdd.push({ ...entry, ...(projectId ? { projectId } : {}) });
  }
  const present = bundle.memory.length - plan.memoryToAdd.length - skipped;
  plan.items.push({
    section: "memory",
    label: "Memory",
    action: plan.memoryToAdd.length ? "add" : "unchanged",
    detail: `${plan.memoryToAdd.length} new, ${present} already here${skipped ? `, ${skipped} skipped` : ""}`,
  });
}

function planPreferences(bundle: SettingsBundle, local: LocalState, plan: ImportPlan) {
  const changed = (
    current: Record<string, unknown> | undefined,
    incoming: Record<string, unknown> | undefined,
    keys: readonly string[],
  ) => {
    const next = acceptedFields(current ?? {}, incoming, keys);
    return Object.keys(next).filter(
      (field) => canonical(next[field]) !== canonical(current?.[field]),
    ).length;
  };
  const settings =
    changed(local.desktop.ui, bundle.desktop.ui, UI_PREFERENCE_KEYS) +
    changed(local.desktop.voice, bundle.desktop.voice, VOICE_PREFERENCE_KEYS) +
    changed(local.desktop.panels, bundle.desktop.panels, PANEL_PREFERENCE_KEYS);
  plan.items.push({
    section: "preferences",
    label: "Appearance, voice and panels",
    action: settings ? "replace" : "unchanged",
    detail: settings ? `${settings} settings` : undefined,
  });
  const localPins = local.desktop.pins ?? [];
  const pins =
    mergePins(localPins, bundle.desktop.pins, {
      project: (name) => (name in plan.projectMap ? plan.projectMap[name] : name),
      space: (id) =>
        local.spaces.find((space) =>
          sameName(space.name, bundle.spaces.find((s) => s.id === id)?.name ?? ""),
        )?.id ?? id,
      smith: (id) => id,
    }).length - localPins.length;
  plan.items.push({
    section: "preferences",
    label: "Rail pins",
    action: pins ? "merge" : "unchanged",
    detail: pins ? `${pins} new` : undefined,
  });
  if (!bundle.keepAwake) return;
  const wanted = bundle.keepAwake.enabled;
  const current = local.keepAwake?.enabled;
  if (current === undefined) {
    plan.items.push({
      section: "preferences",
      label: KEEP_AWAKE,
      action: "skip",
      detail: "Mac only",
    });
    return;
  }
  if (current !== wanted) plan.keepAwake = wanted;
  plan.items.push({
    section: "preferences",
    label: KEEP_AWAKE,
    action: current === wanted ? "unchanged" : "replace",
    detail: current === wanted ? undefined : wanted ? "On" : "Off",
  });
}

const KEEP_AWAKE = "Keep the Mac awake while agents work";

/**
 * Work out what an import would do, without changing anything.
 * @param bundle the parsed bundle
 * @param local this machine's state
 * @param exists whether a folder exists on this machine
 * @param choices the user's answers for projects whose folder is missing
 * @returns the preview and the operations `applyImport` runs
 */
export function planImport(
  bundle: SettingsBundle,
  local: LocalState,
  exists: (path: string) => boolean,
  choices: ProjectChoices = {},
): ImportPlan {
  const plan: ImportPlan = {
    items: [],
    missing: [],
    projectMap: {},
    projectsToAdd: {},
    spaceMembers: {},
    memoryToAdd: [],
  };
  planProjects(bundle, local, exists, choices, plan);
  planSpaces(bundle, local, exists, plan);
  planDaemonSections(bundle, local, plan);
  planMemory(bundle, local, plan);
  planPreferences(bundle, local, plan);
  return plan;
}

/**
 * Every folder the plan needs to check: project folders and loose space folders.
 * @param bundle the parsed bundle
 * @returns absolute paths from the exporting machine
 */
export function bundlePaths(bundle: SettingsBundle): string[] {
  const folders = bundle.spaces.flatMap((space) =>
    space.members.flatMap((member) => (member.kind === "folder" ? [member.path] : [])),
  );
  return [...new Set([...bundle.projects.map((project) => project.path), ...folders])];
}
