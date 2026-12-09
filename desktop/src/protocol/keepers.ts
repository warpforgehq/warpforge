/** Keepers (ADR 0030): agents attached to a task that check its committed change. */
import type { SessionUsageCost } from "./tasks";

export type KeeperWhen = "commit" | "ready" | "ci" | "comments";
export type KeeperResultKind = "findings" | "pass_fail" | "verdict" | "draft";
export type KeeperSeverity = "critical" | "high" | "medium" | "low";
export type KeeperOutcome = "green" | "findings" | "inconclusive" | "error" | "skipped" | "draft";
export type KeeperFindingStatus = "open" | "sent" | "fixed" | "dismissed" | "superseded";

/** A keeper file after its preset is applied and its values are validated. */
export interface KeeperDefinition {
  /** The file stem. */
  id: string;
  name: string;
  description?: string;
  preset?: string;
  when: KeeperWhen;
  result: KeeperResultKind;
  agent?: string;
  model?: string;
  effort?: string;
  timeLimitSecs: number;
  maxRounds: number;
  minSeverity: KeeperSeverity;
  /** Whether a new task in the project starts with this keeper on. */
  defaultOn: boolean;
  /** Globs; a leading `!` excludes. Absent means every path. */
  paths?: string[];
  /** The full prompt template, preamble included, before rendering. */
  prompt: string;
}

/** A built-in keeper **Add keeper** offers, as its file resolves. */
export interface KeeperPreset {
  id: string;
  name: string;
  description?: string;
  when: KeeperWhen;
  /** The preset's own prompt, without the preamble. */
  prompt: string;
}

/** The `keepers.read` reply; `fingerprint` is null when no file has the id. */
export interface KeeperFile {
  id: string;
  /** Relative to the project root. */
  path: string;
  text: string;
  fingerprint: string | null;
}

/** One keeper file from `keepers.list`; an invalid file carries `error`. */
export interface KeeperEntry {
  id: string;
  definition?: KeeperDefinition;
  error?: string;
  warnings?: string[];
}

/** The `keepers.list` reply: the project's files and the presets to offer. */
export interface KeeperList {
  keepers: KeeperEntry[];
  presets: KeeperPreset[];
}

/** A task's per-keeper switches over each file's `default`. */
export interface TaskKeepers {
  overrides: Record<string, boolean>;
  /** The branch a task without a worktree owns: the one its last turn ended on. */
  branch?: string | null;
  /** Why the task's keepers are not checking it now. */
  held?: string | null;
  /** The task's HEAD as the keepers' poll last read it. */
  head?: string | null;
}

/** Why a keeper's fix loop stopped and waits for the owner. */
export type KeeperStop = "max_rounds" | "no_progress";

export type KeeperLoopStatus = "idle" | "waiting" | "fixing" | "needs_you" | "accepted";

/** What a keeper's fix loop is doing, as clients show it. */
export interface KeeperLoopState {
  status: KeeperLoopStatus;
  /** Why it waits, for `waiting`. */
  reason?: string | null;
  stop?: KeeperStop | null;
  rounds: number;
  /** `maxRounds` plus the rounds the owner added. */
  maxRounds: number;
}

/** The owner's answer to a stopped loop (`keepers.decide`). */
export type KeeperDecision = "extend" | "accept" | "off";

export interface KeeperRun {
  id: string;
  taskId: string;
  keeperId: string;
  runNumber: number;
  trigger: KeeperWhen;
  headSha: string;
  baseSha?: string | null;
  startedAt: number;
  finishedAt?: number | null;
  /** Absent while the run is in flight. */
  outcome?: KeeperOutcome | null;
  /** Findings at or above the keeper's `minSeverity`. */
  count: number;
  checkerTaskId?: string | null;
  round: number;
  cost?: SessionUsageCost | null;
  error?: string | null;
  /** A `draft` run's text: the checker's closing message. */
  draft?: string | null;
}

export interface KeeperFinding {
  id: string;
  runId: string;
  key: string;
  severity: KeeperSeverity;
  file?: string | null;
  line?: number | null;
  description: string;
  status: KeeperFindingStatus;
  dismissReason?: string | null;
  resolvedAt?: number | null;
  /** The fixer's answer when it did not fix the finding; advice until the owner accepts it. */
  reply?: KeeperReply | null;
}

/** `rebutted`: not a real problem. `stale`: no longer holds in the current code. */
export type KeeperReplyVerdict = "rebutted" | "stale";

export interface KeeperReply {
  verdict: KeeperReplyVerdict;
  reason: string;
}

/** Resolved findings of one keeper across the project; precision is
 *  `fixed / (fixed + dismissed)`. */
export interface KeeperPrecision {
  keeperId: string;
  fixed: number;
  dismissed: number;
}

/** The reply to `keepers.state`. */
export interface KeeperTaskState {
  taskId: string;
  switches: TaskKeepers;
  runs: KeeperRun[];
  findings: KeeperFinding[];
  precision: KeeperPrecision[];
  /** Keeper id → its fix loop, for every keeper with a run on the task. */
  loops: Record<string, KeeperLoopState>;
}
