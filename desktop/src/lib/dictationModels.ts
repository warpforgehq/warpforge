import type { DictationModel } from "@/lib/dictation";

export type GradeLetter = "A" | "B" | "C" | "D" | "F";

/** A letter grade with its +/− third, e.g. "B−". */
export interface Grade {
  letter: GradeLetter;
  label: string;
}

/** Upper error bound in percent of each band; anything above D is F. */
export const GRADE_CEILINGS = { A: 5, B: 10, C: 20, D: 30 } as const;

/** Wait cutoffs in seconds, fastest first: under all four is four bars. */
export const SPEED_CUTOFFS = [2, 3.5, 7.5, 20] as const;

/** Seconds of speech the wait is measured for. */
export const DICTATION_SECONDS = 30;

const WAIT_WEIGHT = 0.5;
const FREE_WAIT_SECONDS = 3;
const FAST_MAX_ERROR = GRADE_CEILINGS.C;

/**
 * Grade a word error rate: a letter by band, + or − for the better or worse third of it.
 * @param error word error rate in percent
 * @returns the grade; F carries no +/−
 */
export function grade(error: number): Grade {
  let floor = 0;
  for (const [letter, ceiling] of Object.entries(GRADE_CEILINGS) as [GradeLetter, number][]) {
    if (error < ceiling) {
      const third = Math.floor(((error - floor) / (ceiling - floor)) * 3);
      return { letter, label: letter + (["+", "", "−"][third] ?? "") };
    }
    floor = ceiling;
  }
  return { letter: "F", label: "F" };
}

/**
 * Geometric mean, so one weak language counts more than an arithmetic mean would let it.
 * @param values positive numbers
 * @returns their geometric mean
 */
export function geoMean(values: number[]): number {
  return Math.exp(values.reduce((sum, x) => sum + Math.log(x), 0) / values.length);
}

/**
 * Word error rate of a model for one language.
 * @param model catalog model
 * @param language language code
 * @returns the error in percent, or undefined when unsupported or not benchmarked
 */
export function languageError(model: DictationModel, language: string): number | undefined {
  if (!model.languages.includes(language)) return undefined;
  return model.results?.accuracy[language]?.error;
}

/**
 * Seconds to transcribe a 30 s dictation.
 * @param model catalog model
 * @param cpu whether transcription runs without GPU acceleration
 * @returns the wait, or undefined when the model has no speed benchmark
 */
export function waitSeconds(model: DictationModel, cpu: boolean): number | undefined {
  const speed = model.results?.performance[cpu ? "cpu" : "accelerated"];
  return speed ? DICTATION_SECONDS / speed : undefined;
}

/**
 * Speed bars for a wait.
 * @param wait seconds for a 30 s dictation
 * @returns 0 to 4 bars, more is faster
 */
export function speedLevel(wait: number): number {
  return SPEED_CUTOFFS.filter((cutoff) => wait < cutoff).length;
}

export type Pick = "recommended" | "faster" | "accurate";

/** One speech model graded for the preferred languages. */
export interface RatedModel {
  model: DictationModel;
  /** Preferred languages the model does not support. */
  missing: string[];
  /** Geometric mean error over the preferred languages, when every one is benchmarked. */
  error: number | undefined;
  wait: number | undefined;
  picks: Pick[];
}

/** Speech models split into the groups the Voice page lists. */
export interface ModelGroups {
  installed: RatedModel[];
  forYou: RatedModel[];
  missing: RatedModel[];
}

function rate(model: DictationModel, languages: string[], cpu: boolean): RatedModel {
  const missing = languages.filter((language) => !model.languages.includes(language));
  const errors = languages.map((language) => languageError(model, language));
  const known = errors.filter((error): error is number => error !== undefined);
  return {
    model,
    missing,
    error: known.length === languages.length ? geoMean(known) : undefined,
    wait: waitSeconds(model, cpu),
    picks: [],
  };
}

function minBy<T>(items: T[], key: (item: T) => number): T | undefined {
  return items.reduce<T | undefined>(
    (best, item) => (best && key(best) <= key(item) ? best : item),
    undefined,
  );
}

/**
 * Grade speech models for the preferred languages and mark the picks:
 * Recommended trades accuracy against wait, Faster is the quickest with every
 * language at C or better, More accurate has the lowest error.
 * @param models catalog models of every role
 * @param languages preferred language codes
 * @param cpu whether transcription runs without GPU acceleration
 * @returns installed, supported and partly supported models, each best first
 */
export function rankModels(
  models: DictationModel[],
  languages: string[],
  cpu: boolean,
): ModelGroups {
  const rated = models.filter((m) => m.role === "asr").map((m) => rate(m, languages, cpu));
  const scored = rated.filter(
    (r): r is RatedModel & { error: number; wait: number } =>
      r.error !== undefined && r.wait !== undefined,
  );
  const cost = (r: (typeof scored)[number]) =>
    r.error + WAIT_WEIGHT * Math.max(0, r.wait - FREE_WAIT_SECONDS);
  const recommended = minBy(scored, cost);
  const faster = minBy(
    scored.filter((r) =>
      languages.every(
        (language) => (languageError(r.model, language) ?? Infinity) <= FAST_MAX_ERROR,
      ),
    ),
    (r) => r.wait,
  );
  const accurate = minBy(scored, (r) => r.error);
  recommended?.picks.push("recommended");
  if (faster && faster !== recommended) faster.picks.push("faster");
  if (accurate && accurate !== recommended) accurate.picks.push("accurate");

  const rank = (r: RatedModel) =>
    r.error === undefined || r.wait === undefined ? Infinity : cost(r as (typeof scored)[number]);
  const byRank = (a: RatedModel, b: RatedModel) => rank(a) - rank(b);
  const byError = (a: RatedModel, b: RatedModel) =>
    a.missing.length - b.missing.length ||
    supportedError(a, languages) - supportedError(b, languages);
  return {
    installed: rated.filter((r) => r.model.installed).sort(byRank),
    forYou: rated.filter((r) => !r.model.installed && !r.missing.length).sort(byRank),
    missing: rated.filter((r) => !r.model.installed && r.missing.length).sort(byError),
  };
}

function supportedError(r: RatedModel, languages: string[]): number {
  const known = languages
    .map((language) => languageError(r.model, language))
    .filter((error): error is number => error !== undefined);
  return known.length ? geoMean(known) : Infinity;
}
