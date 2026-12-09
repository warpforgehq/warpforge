import { describe, expect, it } from "vitest";

import { changedFields, editKeeperFile, keeperIdFromName, readKeeperFields } from "./keeperFile";

describe("editKeeperFile", () => {
  it("changes one field and keeps comments and unknown keys", () => {
    const text =
      "# team keeper\nversion: 1\npreset: review # built-in\nowner: ops\nmin_severity: low\n";
    expect(editKeeperFile(text, { min_severity: "high" })).toBe(
      "# team keeper\nversion: 1\npreset: review # built-in\nowner: ops\nmin_severity: high\n",
    );
  });

  it("removes a key set back to empty and writes a multi-line prompt as a block", () => {
    const text = "version: 1\npreset: review\ninstructions: Check docs.\n";
    expect(editKeeperFile(text, { instructions: "", prompt: "Line one.\nLine two." })).toBe(
      "version: 1\npreset: review\nprompt: |-\n  Line one.\n  Line two.\n",
    );
  });

  it("builds a new keeper from an empty file", () => {
    expect(
      editKeeperFile("version: 1\n", { name: "Docs", paths: ["docs/**"], prompt: "Check." }),
    ).toBe("version: 1\nname: Docs\npaths:\n  - docs/**\nprompt: Check.\n");
  });
});

describe("readKeeperFields and changedFields", () => {
  it("reads only what the file sets, and diffs it against the form", () => {
    const before = readKeeperFields("version: 1\npreset: review\nwhen: ready\npaths: [src/**]\n");
    expect(before).toEqual({ paths: ["src/**"], when: "ready" });
    expect(changedFields(before, { ...before, name: " ", paths: ["src/**"] })).toEqual({});
    expect(changedFields(before, { ...before, when: undefined })).toEqual({ when: undefined });
  });
});

describe("keeperIdFromName", () => {
  it("slugs the name", () => {
    expect(keeperIdFromName("  API Docs — Check! ")).toBe("api-docs-check");
    expect(keeperIdFromName("Перевірка")).toBe("keeper");
  });
});
