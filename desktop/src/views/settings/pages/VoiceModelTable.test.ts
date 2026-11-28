import { describe, expect, it } from "vitest";

import { combineGrades } from "./VoiceModelTable";

describe("combineGrades", () => {
  it("keeps up to five columns when they fit", () => {
    expect(combineGrades(5, 60)).toBe(false);
    expect(combineGrades(6, 60)).toBe(true);
  });

  it("combines past three languages when the table is narrow", () => {
    expect(combineGrades(3, 20)).toBe(false);
    expect(combineGrades(4, 30)).toBe(true);
    expect(combineGrades(4, 40)).toBe(false);
    expect(combineGrades(5, 37)).toBe(true);
  });
});
