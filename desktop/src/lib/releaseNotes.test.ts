import { describe, expect, it } from "vitest";

import { parseReleaseNotes, releasePageUrl } from "./releaseNotes";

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
