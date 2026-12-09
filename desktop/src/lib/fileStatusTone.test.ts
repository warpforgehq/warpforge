import { describe, expect, it } from "vitest";

import { EXPLORER_STATUS_TONE, FILE_STATUS_TONE } from "./fileStatusTone";

describe("file status tones", () => {
  it("leaves unversioned files uncoloured in the rail but marks them in the Explorer", () => {
    expect(FILE_STATUS_TONE.unversioned).toBe("");
    expect(EXPLORER_STATUS_TONE.unversioned).toBe(FILE_STATUS_TONE.added);
  });

  it("mutes deletions in the rail but keeps them red in the Explorer", () => {
    expect(FILE_STATUS_TONE.deleted).toBe("text-muted-foreground");
    expect(EXPLORER_STATUS_TONE.deleted).toBe("text-destructive");
  });

  it("shares every other colour between the two", () => {
    const { deleted: _r1, unversioned: _r2, ...rail } = FILE_STATUS_TONE;
    const { deleted: _e1, unversioned: _e2, ...explorer } = EXPLORER_STATUS_TONE;
    expect(explorer).toEqual(rail);
  });
});
