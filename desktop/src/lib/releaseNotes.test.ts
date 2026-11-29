import { afterEach, describe, expect, it, vi } from "vitest";

import {
  compareVersions,
  loadReleaseHistory,
  parseChangelog,
  parseReleaseNotes,
  releasePageUrl,
  selectReleaseRange,
} from "./releaseNotes";

const CHANGELOG_SECTION = `## 0.33.0

### Minor Changes

- [#68](https://github.com/o/r/pull/68) [\`8df4cd2\`](https://github.com/o/r/commit/8df4cd2121bceddf31df0181d82106cc9f3d0f05) Thanks [@ephor](https://github.com/ephor)! - **A redesigned app.** New shape.

  - **Tabs for your tasks.** Drag to reorder.

### Patch Changes

- 487694c: Fixed a crash in the built-in browser.
`;

describe("parseReleaseNotes", () => {
  it("turns changeset groups into quiet labels and drops the version heading", () => {
    const sections = parseReleaseNotes(CHANGELOG_SECTION);
    expect(sections.map((s) => s.label)).toEqual(["New", "Fixes"]);
    expect(sections.some((s) => s.body.includes("0.33.0"))).toBe(false);
  });

  it("strips PR, commit and thanks prefixes but keeps bullets and bold", () => {
    const [minor, patch] = parseReleaseNotes(CHANGELOG_SECTION);
    expect(minor.body).toBe(
      "- **A redesigned app.** New shape.\n\n  - **Tabs for your tasks.** Drag to reorder.",
    );
    expect(patch.body).toBe("- Fixed a crash in the built-in browser.");
  });

  it("keeps unknown headings as labels and text before any heading unlabeled", () => {
    expect(parseReleaseNotes("Intro\n\n### Security\n\n- Patched")).toEqual([
      { label: null, body: "Intro" },
      { label: "Security", body: "- Patched" },
    ]);
  });

  it("returns nothing for empty notes", () => {
    expect(parseReleaseNotes(undefined)).toEqual([]);
    expect(parseReleaseNotes("## 1.2.3\n\n### Patch Changes\n\n")).toEqual([]);
  });

  it("links the tagged release page", () => {
    expect(releasePageUrl("0.33.1")).toBe(
      "https://github.com/warpforgehq/warpforge/releases/tag/v0.33.1",
    );
  });
});

const CHANGELOG = `# Changelog

## 0.34.1

### Patch Changes

- Fixed tab focus.

## 0.34.0

### Minor Changes

- Faster tabs.

## 0.33.0

### Patch Changes

- Older release.

## 0.32.0

### Patch Changes

- Oldest release.
`;

describe("parseChangelog", () => {
  it("splits the changelog into version sections, newest first", () => {
    const releases = parseChangelog(CHANGELOG);
    expect(releases.map((release) => release.version)).toEqual([
      "0.34.1",
      "0.34.0",
      "0.33.0",
      "0.32.0",
    ]);
    expect(releases[0].notes).toContain("Fixed tab focus.");
    expect(releases[0].notes).not.toContain("0.34.1");
  });

  it("accepts bracketed headings from older hand-written releases", () => {
    expect(parseChangelog("## [0.31.0]\n\n- Old.\n").map((release) => release.version)).toEqual([
      "0.31.0",
    ]);
  });

  it("returns nothing when there are no version sections", () => {
    expect(parseChangelog("# Changelog\n\nNothing yet.")).toEqual([]);
  });
});

describe("selectReleaseRange", () => {
  const releases = parseChangelog(CHANGELOG);

  it("includes every skipped release up to and including the target", () => {
    expect(selectReleaseRange(releases, "0.32.0", "0.34.1").map((r) => r.version)).toEqual([
      "0.34.1",
      "0.34.0",
      "0.33.0",
    ]);
  });

  it("returns nothing when the versions are the same", () => {
    expect(selectReleaseRange(releases, "0.34.1", "0.34.1")).toEqual([]);
  });

  it("returns nothing for a downgrade instead of older releases", () => {
    expect(selectReleaseRange(releases, "0.35.0", "0.34.1")).toEqual([]);
  });

  it("orders versions numerically, not as strings", () => {
    expect(compareVersions("0.9.0", "0.10.0")).toBe(-1);
    expect(compareVersions("v0.10.0", "0.9.0")).toBe(1);
    expect(compareVersions("0.10.0", "0.10.0")).toBe(0);
  });
});

describe("loadReleaseHistory", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("falls back to the update feed notes when the changelog cannot be fetched", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await expect(loadReleaseHistory("0.32.0", "0.34.1", "feed notes")).resolves.toEqual([
      { version: "0.34.1", notes: "feed notes" },
    ]);
  });

  it("falls back when the changelog response is not ok", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    await expect(loadReleaseHistory("0.32.0", "0.34.1", "feed notes")).resolves.toEqual([
      { version: "0.34.1", notes: "feed notes" },
    ]);
  });

  it("falls back when the changelog has no parseable releases", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, text: async () => "# Changelog\n\nNothing yet." }),
    );
    await expect(loadReleaseHistory("0.32.0", "0.34.1", "feed notes")).resolves.toEqual([
      { version: "0.34.1", notes: "feed notes" },
    ]);
  });

  it("returns the whole range when the changelog loads", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => CHANGELOG }));
    const history = await loadReleaseHistory("0.32.0", "0.34.1");
    expect(history.map((release) => release.version)).toEqual(["0.34.1", "0.34.0", "0.33.0"]);
  });

  it("shows only the target when the previous version is unknown", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => CHANGELOG }));
    const history = await loadReleaseHistory(undefined, "0.34.1");
    expect(history.map((release) => release.version)).toEqual(["0.34.1"]);
  });
});
