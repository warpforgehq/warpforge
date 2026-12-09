import type {
  AgentConfig,
  AutomationInput,
  KeepAwakeSettings,
  SmithBudget,
  SmithPermissions,
  SpaceMember,
} from "@/protocol";

import type { DesktopPrefs } from "./desktopPrefs";

export const SETTINGS_BUNDLE_KIND = "warpforge-settings";
export const SETTINGS_BUNDLE_SCHEMA_VERSION = 1;

export interface BundleProject {
  name: string;
  path: string;
}

export interface BundleSpace {
  /** The exporting machine's id; only used to carry space pins across. */
  id: string;
  name: string;
  members: SpaceMember[];
}

export type BundleAgent = Pick<
  AgentConfig,
  "id" | "displayName" | "acpCommand" | "enabled" | "models" | "lastModel"
>;

export type BundleAutomation = AutomationInput;

export interface BundleSmith {
  /** The exporting machine's id; only used to carry Smith pins across. */
  id: string;
  name: string;
  homeProject: string;
  allowedProjects: string[];
  agent: string;
  model?: string;
  soul: string;
  charter: string;
  permissions: SmithPermissions;
  budget: SmithBudget;
  color?: number;
}

export interface BundleMemory {
  /** `global`, or `project` with `projectId` set. */
  scope: "global" | "project";
  projectId?: string;
  kind: string;
  content: string;
  tags: string[];
}

export interface SettingsBundle {
  kind: typeof SETTINGS_BUNDLE_KIND;
  schemaVersion: number;
  exportedAt: string;
  desktop: DesktopPrefs;
  agents: BundleAgent[];
  projects: BundleProject[];
  spaces: BundleSpace[];
  automations: BundleAutomation[];
  smiths: BundleSmith[];
  /** Absent unless the user opted in at export. */
  memory?: BundleMemory[];
  /** Absent in bundles exported before keep-awake existed. */
  keepAwake?: KeepAwakeSettings;
}

export class BundleError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse an exported settings file, refusing anything that is not a bundle this
 * version understands.
 * @param text the file's contents
 * @returns the bundle, with every section present
 * @throws BundleError when the file is not JSON, not a bundle, or a newer schema
 */
export function parseBundle(text: string): SettingsBundle {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BundleError("This file is not valid JSON.");
  }
  if (!isRecord(raw) || raw.kind !== SETTINGS_BUNDLE_KIND) {
    throw new BundleError("This file is not a Warpforge settings export.");
  }
  const version = raw.schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new BundleError("This settings export has no valid schema version.");
  }
  if (version > SETTINGS_BUNDLE_SCHEMA_VERSION) {
    throw new BundleError(
      `This settings export uses format ${version}; this version of Warpforge reads up to ${SETTINGS_BUNDLE_SCHEMA_VERSION}. Update Warpforge and try again.`,
    );
  }
  const list = <T>(key: string): T[] => (Array.isArray(raw[key]) ? (raw[key] as T[]) : []);
  const desktop = isRecord(raw.desktop) ? raw.desktop : {};
  const section = (key: string) => (isRecord(desktop[key]) ? desktop[key] : undefined);
  return {
    kind: SETTINGS_BUNDLE_KIND,
    schemaVersion: version,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : "",
    desktop: {
      ui: section("ui"),
      voice: section("voice"),
      panels: section("panels"),
      pins: Array.isArray(desktop.pins) ? (desktop.pins as DesktopPrefs["pins"]) : undefined,
    },
    agents: list<BundleAgent>("agents").filter((agent) => typeof agent?.id === "string"),
    projects: list<BundleProject>("projects").filter(
      (project) => typeof project?.name === "string" && typeof project?.path === "string",
    ),
    spaces: list<BundleSpace>("spaces").filter(
      (space) => typeof space?.name === "string" && Array.isArray(space?.members),
    ),
    automations: list<BundleAutomation>("automations").filter(
      (automation) =>
        typeof automation?.name === "string" && typeof automation?.project === "string",
    ),
    smiths: list<BundleSmith>("smiths").filter(
      (smith) => typeof smith?.name === "string" && typeof smith?.homeProject === "string",
    ),
    memory: Array.isArray(raw.memory)
      ? list<BundleMemory>("memory").filter((entry) => typeof entry?.content === "string")
      : undefined,
    keepAwake:
      isRecord(raw.keepAwake) && typeof raw.keepAwake.enabled === "boolean"
        ? { enabled: raw.keepAwake.enabled }
        : undefined,
  };
}
