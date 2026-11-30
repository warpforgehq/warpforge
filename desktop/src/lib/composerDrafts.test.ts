import { beforeEach, describe, expect, it } from "vitest";

import { loadDraft, saveDraft } from "./composerDrafts";

describe("composer drafts", () => {
  beforeEach(() => window.localStorage.clear());

  it("restores saved text per key", () => {
    saveDraft("t_1", "follow-up question");
    saveDraft("t_2", "other");
    expect(loadDraft("t_1")).toBe("follow-up question");
    expect(loadDraft("t_2")).toBe("other");
    expect(loadDraft("t_3")).toBe("");
  });

  it("removes the entry when the text is emptied", () => {
    saveDraft("t_1", "draft");
    saveDraft("t_1", "");
    expect(loadDraft("t_1")).toBe("");
    expect(window.localStorage.getItem("wf-draft:t_1")).toBeNull();
  });
});
