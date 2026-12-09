import { beforeEach, describe, expect, it } from "vitest";

import type {
  AgentConfig,
  Automation,
  AutomationInput,
  KeepAwakeSettings,
  Memory,
  SmithDetail,
  SmithInput,
  Space,
  SpaceMember,
} from "@/protocol";
import { usePins } from "@/store/pins";

import { applyImport, type ImportClient } from "./apply";
import { applyDesktopPrefs, collectDesktopPrefs, type DesktopPrefs } from "./desktopPrefs";
import { buildBundle } from "./exportBundle";
import { type LocalState, planImport } from "./plan";
import { isSecretKey } from "./secrets";
import { BundleError, parseBundle, type SettingsBundle } from "./types";

class FakeDaemon implements ImportClient {
  projects: { name: string; path: string }[] = [];
  spaces: Space[] = [];
  agents: AgentConfig[] = [];
  automations: Automation[] = [];
  smiths: SmithDetail[] = [];
  memory: Memory[] = [];
  keepAwake: KeepAwakeSettings = { enabled: false };
  private next = 0;

  private id(prefix: string) {
    return `${prefix}-${++this.next}`;
  }

  async addProject(path: string, name?: string) {
    if (this.projects.some((p) => p.name === name || p.path === path)) {
      throw new Error("already registered");
    }
    this.projects.push({ name: name ?? path, path });
    return { name };
  }

  async createSpace(name: string) {
    const space: Space = { id: this.id("space"), name, members: [] };
    this.spaces.push(space);
    return space;
  }

  async addSpaceMember(id: string, member: SpaceMember) {
    const space = this.spaces.find((s) => s.id === id)!;
    if (
      member.kind === "project" &&
      this.spaces.some((s) => s.members.some((m) => m.kind === "project" && m.name === member.name))
    ) {
      throw new Error(`Project "${member.name}" already belongs to a space`);
    }
    space.members.push(member);
    return space;
  }

  async saveAgents(agents: AgentConfig[]) {
    this.agents = agents;
  }

  async createAutomation(input: AutomationInput) {
    const automation = { ...input, id: this.id("auto"), createdAt: 1, updatedAt: 1 } as Automation;
    this.automations.push(automation);
    return automation;
  }

  async updateAutomation(id: string, patch: Partial<Automation>) {
    const index = this.automations.findIndex((a) => a.id === id);
    this.automations[index] = { ...this.automations[index], ...patch } as Automation;
    return this.automations[index];
  }

  async createSmith(input: SmithInput) {
    const { soul = "", charter = "", accountId: _accountId, model, ...rest } = input;
    const detail: SmithDetail = {
      smith: {
        ...rest,
        ...(model ? { model } : {}),
        id: this.id("smith"),
        threadTaskId: "t",
        soulRev: "1",
        charterRev: "1",
        createdAt: 1,
      },
      soul,
      charter,
    };
    this.smiths.push(detail);
    return detail;
  }

  async updateSmith(id: string, patch: Partial<SmithInput>) {
    const detail = this.smiths.find((s) => s.smith.id === id)!;
    const { soul, charter, ...rest } = patch;
    Object.assign(detail.smith, rest);
    if (soul !== undefined) detail.soul = soul;
    if (charter !== undefined) detail.charter = charter;
    return detail;
  }

  async storeMemory(params: {
    content: string;
    kind?: string;
    tags?: string[];
    projectId?: string;
  }) {
    const entry: Memory = {
      id: this.id("mem"),
      scope: params.projectId ? `project:${params.projectId}` : "global",
      projectId: params.projectId ?? null,
      kind: params.kind ?? "note",
      content: params.content,
      tags: params.tags ?? [],
      createdAt: 1,
      updatedAt: 1,
      lastAccessed: 1,
    };
    this.memory.push(entry);
    return entry;
  }

  async setKeepAwake(enabled: boolean) {
    this.keepAwake = { enabled };
    return this.keepAwake;
  }

  local(desktop: DesktopPrefs = {}): LocalState {
    return {
      desktop,
      agents: this.agents,
      projects: this.projects,
      spaces: this.spaces,
      automations: this.automations,
      smiths: this.smiths,
      memory: this.memory,
      keepAwake: this.keepAwake,
    };
  }
}

const SECRET = "sk-ant-api03-SECRETVALUE";

function sourceMachine(): SettingsBundle {
  const automation: Automation = {
    id: "a1",
    project: "api",
    name: "Nightly triage",
    prompt: "Triage new issues",
    agent: "claude",
    model: "opus",
    configOverrides: {},
    trigger: { preset: "daily", cron: "0 9 * * *" },
    timezone: "Europe/Kyiv",
    precheck: null,
    enabled: true,
    missedRunGraceMinutes: 720,
    reuseSession: false,
    worktree: true,
    worktreeBase: null,
    createdAt: 1,
    updatedAt: 1,
    lastTaskId: "task-1",
  };
  const smith = {
    smith: {
      id: "smith-old",
      name: "Ada",
      homeProject: "api",
      allowedProjects: ["api", "infra"],
      agent: "claude",
      model: "opus",
      accountId: "claude:work",
      budget: { usdPerDay: 5 },
      permissions: { writePaths: [], push: true, createPr: true },
      threadTaskId: "thread-1",
      soulRev: "r1",
      charterRev: "r1",
      createdAt: 1,
      color: 2,
    },
    soul: "Calm reviewer.",
    charter: "Keep the API green.",
  } satisfies SmithDetail;
  return buildBundle({
    desktop: {
      ui: { theme: "dusk", fontSize: 16, apiToken: SECRET },
      voice: { language: "uk", customWords: "Warpforge" },
      pins: [
        { kind: "project", id: "api" },
        { kind: "space", id: "space-old" },
        { kind: "smith", id: "smith-old" },
        { kind: "task", id: "task-1" },
      ],
    },
    agents: [
      {
        id: "claude",
        displayName: "Claude",
        acpCommand: `ANTHROPIC_API_KEY=${SECRET} claude-agent-acp`,
        enabled: true,
        models: [],
        lastModel: "opus",
      },
    ],
    projects: [
      { name: "api", path: "/old/api", portRange: [4000, 4099], declaredServices: [] },
      { name: "infra", path: "/old/infra", portRange: [4100, 4199], declaredServices: [] },
    ],
    spaces: [
      {
        id: "space-old",
        name: "Product",
        members: [
          { kind: "project", name: "api" },
          { kind: "project", name: "infra" },
        ],
      },
    ],
    automations: [automation],
    smiths: [smith],
    memory: [
      {
        id: "m1",
        scope: "global",
        kind: "preference",
        content: "Prefers short commits",
        tags: [],
        createdAt: 1,
        updatedAt: 1,
        lastAccessed: 1,
      },
      {
        id: "m2",
        scope: "project:infra",
        projectId: "infra",
        kind: "gotcha",
        content: "Helm values live in charts/",
        tags: ["helm"],
        createdAt: 1,
        updatedAt: 1,
        lastAccessed: 1,
      },
    ],
    keepAwake: { enabled: true },
  });
}

const everywhere = () => true;

describe("settings bundle", () => {
  beforeEach(() => {
    usePins.setState({ pins: [] });
  });

  it("never carries a secret", () => {
    const bundle = sourceMachine();
    const text = JSON.stringify(bundle);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("claude:work");
    const keys: string[] = [];
    JSON.parse(text, (key, value: unknown) => {
      keys.push(key);
      return value;
    });
    expect(keys.filter(isSecretKey)).toEqual([]);
    expect(bundle.agents[0].acpCommand).toBe("claude-agent-acp");
  });

  it("leaves task pins and tabs out of the bundle", () => {
    const bundle = sourceMachine();
    expect(bundle.desktop.pins?.map((pin) => pin.kind)).toEqual(["project", "space", "smith"]);
    expect(bundle.desktop).not.toHaveProperty("tabs");
  });

  it("ignores task pins and tabs from an older bundle", () => {
    const older = sourceMachine();
    const raw = JSON.stringify({
      ...older,
      desktop: {
        ...older.desktop,
        pins: [{ kind: "task", id: "task-9" }],
        tabs: { open: ["task-9"], pinned: [] },
      },
    });
    const bundle = parseBundle(raw);
    expect(bundle.desktop).not.toHaveProperty("tabs");
    const noop = { project: () => null, space: () => null, smith: () => null };
    applyDesktopPrefs(bundle.desktop, noop);
    expect(usePins.getState().pins).toEqual([]);
  });

  it("keeps the command of an agent that already exists here", async () => {
    const bundle = sourceMachine();
    const target = new FakeDaemon();
    const command = "ANTHROPIC_API_KEY=local-key /opt/bin/claude-agent-acp";
    target.agents = [
      { id: "claude", displayName: "Claude", acpCommand: command, enabled: false, models: [] },
    ];
    const plan = planImport(bundle, target.local(), everywhere);
    await applyImport(bundle, plan, target.local(), target);
    expect(target.agents).toHaveLength(1);
    expect(target.agents[0]).toMatchObject({
      acpCommand: command,
      enabled: true,
      lastModel: "opus",
    });
  });

  it("round-trips into a clean machine", async () => {
    const bundle = parseBundle(JSON.stringify(sourceMachine()));
    const target = new FakeDaemon();
    const plan = planImport(bundle, target.local(), everywhere);
    expect(plan.missing).toEqual([]);
    const result = await applyImport(bundle, plan, target.local(), target);
    expect(result.warnings).toEqual([]);

    expect(target.projects).toEqual([
      { name: "api", path: "/old/api" },
      { name: "infra", path: "/old/infra" },
    ]);
    expect(target.spaces.map((s) => [s.name, s.members])).toEqual([
      ["Product", bundle.spaces[0].members],
    ]);
    expect(target.agents[0]).toMatchObject({ id: "claude", acpCommand: "claude-agent-acp" });
    expect(target.automations[0]).toMatchObject({ name: "Nightly triage", project: "api" });
    expect(target.smiths[0].smith).toMatchObject({
      name: "Ada",
      allowedProjects: ["api", "infra"],
    });
    expect(target.smiths[0].smith.accountId).toBeUndefined();
    expect(target.memory.map((m) => [m.scope, m.content])).toEqual([
      ["global", "Prefers short commits"],
      ["project:infra", "Helm values live in charts/"],
    ]);
    expect(target.keepAwake).toEqual({ enabled: true });

    const again = buildBundle({
      desktop: bundle.desktop,
      agents: target.agents,
      projects: target.projects.map((p) => ({ ...p, portRange: [0, 0], declaredServices: [] })),
      spaces: target.spaces,
      automations: target.automations,
      smiths: target.smiths,
      memory: target.memory,
      keepAwake: target.keepAwake,
      now: new Date(bundle.exportedAt),
    });
    const withoutIds = (b: SettingsBundle) => ({
      ...b,
      spaces: b.spaces.map(({ id: _id, ...rest }) => rest),
      smiths: b.smiths.map(({ id: _id, ...rest }) => rest),
    });
    expect(withoutIds(again)).toEqual(withoutIds(bundle));

    applyDesktopPrefs(bundle.desktop, result.remap);
    expect(usePins.getState().pins).toEqual([
      { kind: "project", id: "api" },
      { kind: "space", id: target.spaces[0].id },
      { kind: "smith", id: target.smiths[0].smith.id },
    ]);
  });

  it("previews keep-awake like a single setting", () => {
    const bundle = sourceMachine();
    const target = new FakeDaemon();
    const item = (plan: ReturnType<typeof planImport>) =>
      plan.items.find((entry) => /awake/i.test(entry.label));

    const change = planImport(bundle, target.local(), everywhere);
    expect(item(change)).toMatchObject({ action: "replace", detail: "On" });
    expect(change.keepAwake).toBe(true);

    target.keepAwake = { enabled: true };
    const same = planImport(bundle, target.local(), everywhere);
    expect(item(same)?.action).toBe("unchanged");
    expect(same.keepAwake).toBeUndefined();
  });

  it("leaves keep-awake alone when the bundle or this machine lacks it", async () => {
    const { keepAwake: _keepAwake, ...older } = sourceMachine();
    const bundle = parseBundle(JSON.stringify(older));
    expect(bundle.keepAwake).toBeUndefined();
    const target = new FakeDaemon();
    target.keepAwake = { enabled: true };
    const plan = planImport(bundle, target.local(), everywhere);
    expect(plan.items.some((entry) => /awake/i.test(entry.label))).toBe(false);
    await applyImport(bundle, plan, target.local(), target);
    expect(target.keepAwake).toEqual({ enabled: true });

    const offMac = { ...target.local(), keepAwake: undefined };
    const skipped = planImport(sourceMachine(), offMac, everywhere);
    expect(skipped.keepAwake).toBeUndefined();
    expect(skipped.items).toContainEqual(expect.objectContaining({ action: "skip" }));
  });

  it("asks about project folders that are not on this machine", async () => {
    const bundle = sourceMachine();
    const target = new FakeDaemon();
    const exists = (path: string) => path !== "/old/infra";

    const unanswered = planImport(bundle, target.local(), exists);
    expect(unanswered.missing).toEqual([{ name: "infra", path: "/old/infra", choice: null }]);
    expect(unanswered.projectMap.infra).toBeNull();
    expect(unanswered.spaceMembers["space-old"]).toEqual([{ kind: "project", name: "api" }]);
    expect(unanswered.memoryToAdd.map((m) => m.content)).toEqual(["Prefers short commits"]);

    const mapped = planImport(bundle, target.local(), exists, { infra: "/new/infra" });
    expect(mapped.missing).toEqual([{ name: "infra", path: "/old/infra", choice: "/new/infra" }]);
    await applyImport(bundle, mapped, target.local(), target);
    expect(target.projects).toContainEqual({ name: "infra", path: "/new/infra" });
    expect(target.smiths[0].smith.allowedProjects).toEqual(["api", "infra"]);

    const skipped = planImport(bundle, new FakeDaemon().local(), exists, { infra: null });
    expect(skipped.items).toContainEqual(
      expect.objectContaining({ section: "projects", label: "infra", action: "skip" }),
    );
  });

  it("does not duplicate anything when imported twice", async () => {
    const bundle = sourceMachine();
    const target = new FakeDaemon();
    for (let run = 0; run < 2; run++) {
      const local = target.local(collectDesktopPrefs());
      const plan = planImport(bundle, local, everywhere);
      const result = await applyImport(bundle, plan, local, target);
      expect(result.warnings).toEqual([]);
      applyDesktopPrefs(bundle.desktop, result.remap);
    }
    expect(target.projects).toHaveLength(2);
    expect(target.spaces).toHaveLength(1);
    expect(target.spaces[0].members).toHaveLength(2);
    expect(target.automations).toHaveLength(1);
    expect(target.smiths).toHaveLength(1);
    expect(target.memory).toHaveLength(2);
    expect(usePins.getState().pins).toHaveLength(3);

    const third = planImport(bundle, target.local(collectDesktopPrefs()), everywhere);
    const daemonItems = third.items.filter((item) => item.section !== "preferences");
    expect(daemonItems.every((item) => item.action === "unchanged")).toBe(true);
  });

  it("refuses a bundle from a newer format before reading it", () => {
    const newer = JSON.stringify({ ...sourceMachine(), schemaVersion: 99 });
    expect(() => parseBundle(newer)).toThrow(BundleError);
    expect(() => parseBundle(JSON.stringify({ hello: 1 }))).toThrow(/not a Warpforge/);
    expect(() => parseBundle("{")).toThrow(/not valid JSON/);
  });

  it("drops malformed desktop sections instead of crashing the preview", () => {
    const broken = JSON.stringify({
      ...sourceMachine(),
      desktop: { ui: "dark", voice: 3, panels: null, pins: "x", tabs: [] },
    });
    const bundle = parseBundle(broken);
    expect(bundle.desktop).toEqual({});
    expect(() => planImport(bundle, new FakeDaemon().local(), everywhere)).not.toThrow();
  });
});
