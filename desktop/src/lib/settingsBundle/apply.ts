import type {
  AgentConfig,
  Automation,
  AutomationInput,
  AutomationPatch,
  KeepAwakeSettings,
  Memory,
  SmithDetail,
  SmithInput,
  SmithPatch,
  Space,
  SpaceMember,
} from "@/protocol";

import type { IdRemap } from "./desktopPrefs";
import { toBundleAutomation, toBundleSmith } from "./exportBundle";
import { canonical, type ImportPlan, type LocalState, mappedSmith } from "./plan";
import type { SettingsBundle } from "./types";

/** The daemon calls an import makes. */
export interface ImportClient {
  addProject(path: string, name?: string): Promise<{ name?: string }>;
  createSpace(name: string): Promise<Space>;
  addSpaceMember(id: string, member: SpaceMember): Promise<Space>;
  saveAgents(agents: AgentConfig[]): Promise<void>;
  createAutomation(input: AutomationInput): Promise<Automation>;
  updateAutomation(id: string, patch: AutomationPatch): Promise<Automation>;
  createSmith(input: SmithInput): Promise<SmithDetail>;
  updateSmith(id: string, patch: SmithPatch): Promise<SmithDetail>;
  storeMemory(params: {
    content: string;
    kind?: string;
    tags?: string[];
    projectId?: string;
  }): Promise<Memory>;
  setKeepAwake(enabled: boolean): Promise<KeepAwakeSettings>;
}

export interface ImportResult {
  /** Steps that failed; the rest of the import still ran. */
  warnings: string[];
  /** How bundle ids map onto this machine, for the desktop stores. */
  remap: IdRemap;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The local command is kept: the exported one has lost its inline env and may
// name a path that exists only on the exporting machine.
function mergedAgents(bundle: SettingsBundle, local: AgentConfig[]): AgentConfig[] {
  const merged = local.map((agent) => {
    const incoming = bundle.agents.find((entry) => entry.id === agent.id);
    if (!incoming) return agent;
    return {
      ...agent,
      displayName: incoming.displayName || agent.displayName,
      enabled: incoming.enabled,
      models: incoming.models?.length ? incoming.models : agent.models,
      ...(incoming.lastModel ? { lastModel: incoming.lastModel } : {}),
    };
  });
  const added = bundle.agents
    .filter((agent) => !local.some((entry) => entry.id === agent.id))
    .map((agent) => ({ ...agent, models: agent.models ?? [] }));
  return [...merged, ...added];
}

/**
 * Write the daemon-owned sections of a bundle through the daemon, in
 * dependency order: projects, spaces, agents, automations, Smiths, memory,
 * keep-awake.
 * Calls run one at a time: later steps name projects and spaces the earlier
 * ones create, and the daemon rewrites each registry file whole.
 * @param bundle the parsed bundle
 * @param plan the plan the user confirmed
 * @param local this machine's state the plan was made against
 * @param client the daemon
 * @returns failures and the id translation for pins
 */
export async function applyImport(
  bundle: SettingsBundle,
  plan: ImportPlan,
  local: LocalState,
  client: ImportClient,
): Promise<ImportResult> {
  const warnings: string[] = [];
  const projectMap = { ...plan.projectMap };
  const attempt = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
      return true;
    } catch (error) {
      warnings.push(`${what}: ${message(error)}`);
      return false;
    }
  };

  for (const [name, path] of Object.entries(plan.projectsToAdd)) {
    const added = await attempt(`Project ${name}`, () => client.addProject(path, name));
    if (!added) projectMap[name] = null;
  }

  const spaceIds: Record<string, string> = {};
  for (const space of bundle.spaces) {
    const existing = local.spaces.find(
      (entry) => entry.name.trim().toLowerCase() === space.name.trim().toLowerCase(),
    );
    let id = existing?.id;
    if (!id) {
      await attempt(`Space ${space.name}`, async () => {
        id = (await client.createSpace(space.name)).id;
      });
    }
    if (!id) continue;
    spaceIds[space.id] = id;
    for (const member of plan.spaceMembers[space.id] ?? []) {
      const failedProject = member.kind === "project" && projectMap[member.name] === null;
      if (failedProject) continue;
      const label = member.kind === "project" ? member.name : member.path;
      await attempt(`Space ${space.name}, ${label}`, () => client.addSpaceMember(id!, member));
    }
  }

  if (bundle.agents.length) {
    await attempt("Agents", () => client.saveAgents(mergedAgents(bundle, local.agents)));
  }

  for (const automation of bundle.automations) {
    const project =
      automation.project in projectMap ? projectMap[automation.project] : automation.project;
    if (!project) continue;
    const input = { ...automation, project };
    const existing = local.automations.find(
      (entry) => entry.project === project && entry.name === automation.name,
    );
    if (existing && canonical(toBundleAutomation(existing)) === canonical(input)) continue;
    await attempt(`Automation ${automation.name}`, () =>
      existing
        ? client.updateAutomation(existing.id, {
            ...input,
            model: input.model ?? undefined,
            precheck: input.precheck ?? "",
          })
        : client.createAutomation(input),
    );
  }

  const smithIds: Record<string, string> = {};
  for (const smith of bundle.smiths) {
    const mapped = mappedSmith(smith, projectMap);
    if (!mapped) continue;
    const { id: bundleId, homeProject, ...fields } = mapped;
    const existing = local.smiths.find(
      (entry) => entry.smith.name.trim().toLowerCase() === smith.name.trim().toLowerCase(),
    );
    if (existing && canonical({ ...toBundleSmith(existing), id: bundleId }) === canonical(mapped)) {
      smithIds[bundleId] = existing.smith.id;
      continue;
    }
    await attempt(`Smith ${smith.name}`, async () => {
      const saved = existing
        ? await client.updateSmith(existing.smith.id, { ...fields, model: fields.model ?? "" })
        : await client.createSmith({ ...fields, homeProject });
      smithIds[bundleId] = saved.smith.id;
    });
  }

  for (const entry of plan.memoryToAdd) {
    await attempt("Memory", () =>
      client.storeMemory({
        content: entry.content,
        kind: entry.kind,
        tags: entry.tags,
        projectId: entry.scope === "project" ? entry.projectId : undefined,
      }),
    );
  }

  const keepAwake = plan.keepAwake;
  if (keepAwake !== undefined) {
    await attempt("Keep the Mac awake", () => client.setKeepAwake(keepAwake));
  }

  return {
    warnings,
    remap: {
      project: (name) => (name in projectMap ? projectMap[name] : name),
      space: (id) => spaceIds[id] ?? null,
      smith: (id) => smithIds[id] ?? null,
    },
  };
}
