import { describe, expect, it } from "vitest";

import { DICTATION_CATALOG, SPEECH_MODELS } from "@/test/dictationCatalog";

import { geoMean, grade, rankModels, speedLevel, waitSeconds } from "./dictationModels";

function picks(languages: string[], cpu = false) {
  const groups = rankModels(DICTATION_CATALOG, languages, cpu);
  const all = [...groups.installed, ...groups.forYou, ...groups.missing];
  const of = (pick: string) => all.find((r) => r.picks.includes(pick as never))?.model.id;
  return { groups, recommended: of("recommended"), faster: of("faster"), accurate: of("accurate") };
}

describe("grade", () => {
  it.each([
    [0, "A+"],
    [2, "A"],
    [4.9, "A−"],
    [5, "B+"],
    [9.99, "B−"],
    [12, "C+"],
    [19, "C−"],
    [25, "D"],
    [30, "F"],
    [80, "F"],
  ])("%s%% is %s", (error, label) => {
    expect(grade(error).label).toBe(label);
  });
});

describe("geoMean", () => {
  it("weighs one bad language more than an arithmetic mean", () => {
    expect(geoMean([4, 9])).toBeCloseTo(6);
    expect(geoMean([5.71, 4.26])).toBeCloseTo(4.93, 2);
  });
});

describe("speed", () => {
  it("waits for 30 s of speech, accelerated unless on CPU", () => {
    const large = SPEECH_MODELS.find((m) => m.id === "whisper-large-v3")!;
    expect(waitSeconds(large, false)).toBeCloseTo(15.04, 2);
    expect(waitSeconds(large, true)).toBeCloseTo(30.93, 2);
  });

  it("maps waits to bars at 2 / 3.5 / 7.5 / 20 s", () => {
    expect([1, 2, 3, 5, 10, 25].map(speedLevel)).toEqual([4, 3, 3, 2, 1, 0]);
  });
});

describe("rankModels", () => {
  it("picks for Ukrainian and English", () => {
    const { groups, recommended, faster, accurate } = picks(["uk", "en"]);
    expect(recommended).toBe("parakeet-ultra");
    expect(faster).toBe("parakeet-tdt-0.6b-v3");
    expect(accurate).toBeUndefined();
    expect(groups.forYou.map((r) => r.model.id)).toEqual([
      "parakeet-ultra",
      "parakeet-tdt-0.6b-v3",
      "whisper-large-v3-turbo",
      "whisper-large-v3",
      "whisper-small",
    ]);
    expect(groups.missing).toEqual([]);
  });

  it("keeps Faster to models with every language at C or better", () => {
    const { faster } = picks(["uk", "ru", "en"], true);
    expect(faster).toBe("parakeet-tdt-0.6b-v3");
    expect(picks(["uk"]).groups.forYou.find((r) => r.model.id === "whisper-small")?.picks).toEqual(
      [],
    );
  });

  it("picks for Ukrainian, Russian and English", () => {
    const { recommended, accurate } = picks(["uk", "ru", "en"]);
    expect(recommended).toBe("parakeet-ultra");
    expect(accurate).toBe("whisper-large-v3");
  });

  it("picks for Japanese only and groups models without it", () => {
    const { groups, recommended, faster, accurate } = picks(["ja"]);
    expect(recommended).toBe("whisper-large-v3-turbo");
    expect(faster).toBe("whisper-small");
    expect(accurate).toBe("whisper-large-v3");
    expect(groups.missing.map((r) => r.model.id)).toEqual([
      "parakeet-ultra",
      "parakeet-tdt-0.6b-v3",
    ]);
    expect(groups.missing[0].missing).toEqual(["ja"]);
  });

  it("sorts the missing group by how many languages are missing, then accuracy", () => {
    const { groups } = picks(["ja", "ko", "en"]);
    expect(groups.missing.map((r) => [r.model.id, r.missing.length])).toEqual([
      ["whisper-large-v3", 1],
      ["whisper-large-v3-turbo", 1],
      ["whisper-small", 1],
      ["parakeet-ultra", 2],
      ["parakeet-tdt-0.6b-v3", 2],
    ]);
  });

  it("lists installed models apart, whatever they support", () => {
    const models = DICTATION_CATALOG.map((m) =>
      m.id === "parakeet-ultra" ? { ...m, installed: true } : m,
    );
    const groups = rankModels(models, ["ja"], false);
    expect(groups.installed.map((r) => r.model.id)).toEqual(["parakeet-ultra"]);
    expect(groups.missing.map((r) => r.model.id)).toEqual(["parakeet-tdt-0.6b-v3"]);
  });
});
