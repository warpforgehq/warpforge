export interface ReleaseNoteSection {
  /** Quiet group label ("New", "Fixes"); null for text before any group heading. */
  label: string | null;
  /** Markdown body of the group with changelog bookkeeping removed. */
  body: string;
}

const GROUP_LABELS: Record<string, string> = {
  "major changes": "Highlights",
  "minor changes": "New",
  "patch changes": "Fixes",
};

const VERSION_HEADING = /^#{1,2}\s+\[?v?\d+\.\d+\.\d+\]?.*$/;
const GROUP_HEADING = /^###\s+(.+?)\s*$/;
// Changesets' GitHub formatter: "[#69](…) [`8af672c`](…) Thanks [@user](…)! - ".
const GITHUB_PREFIX =
  /^(\s*[-*]\s+)(?:\[#\d+\]\([^)]*\)\s+)?(?:\[`[0-9a-f]{7,40}`\]\([^)]*\)\s+)?(?:Thanks\s+(?:\[@[^\]]+\]\([^)]*\)(?:,\s*)?)+!\s+)?-\s+/;
// Changesets' default formatter: "abc1234: ".
const HASH_PREFIX = /^(\s*[-*]\s+)[0-9a-f]{7,40}:\s+/;

function stripPrefix(line: string): string {
  const github = line.replace(GITHUB_PREFIX, "$1");
  return github === line ? line.replace(HASH_PREFIX, "$1") : github;
}

/**
 * Turns a Changesets CHANGELOG section into readable groups.
 * @param notes Raw release notes markdown, as published with the release.
 * @returns Non-empty groups in source order; empty when there is nothing to show.
 */
export function parseReleaseNotes(notes: string | null | undefined): ReleaseNoteSection[] {
  const sections: ReleaseNoteSection[] = [];
  let current: { label: string | null; lines: string[] } = { label: null, lines: [] };
  const flush = () => {
    const body = current.lines.join("\n").trim();
    if (body) sections.push({ label: current.label, body });
  };
  for (const line of (notes ?? "").replace(/\r\n/g, "\n").split("\n")) {
    if (VERSION_HEADING.test(line)) continue;
    const group = GROUP_HEADING.exec(line);
    if (group) {
      flush();
      const heading = group[1];
      current = { label: GROUP_LABELS[heading.toLowerCase()] ?? heading, lines: [] };
      continue;
    }
    current.lines.push(stripPrefix(line));
  }
  flush();
  return sections;
}

/**
 * GitHub release page for a version.
 * @param version Version with or without the leading "v".
 * @returns URL of the tagged release.
 */
export function releasePageUrl(version: string): string {
  return `https://github.com/warpforgehq/warpforge/releases/tag/v${version.replace(/^v/, "")}`;
}

export interface ChangelogRelease {
  /** Version without a leading "v". */
  version: string;
  /** Raw markdown of that release's changelog section. */
  notes: string;
}

const CHANGELOG_VERSION_HEADING = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?\s*$/;

function versionParts(version: string): number[] {
  return version
    .replace(/^v/, "")
    .split("-")[0]
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
}

/**
 * Compares two x.y.z version strings.
 * @param a First version, with or without a leading "v".
 * @param b Second version, with or without a leading "v".
 * @returns -1 when a is older, 1 when newer, 0 when equal.
 */
export function compareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Splits CHANGELOG.md into its per-version sections.
 * @param changelog Raw CHANGELOG.md markdown.
 * @returns Release sections in source order (newest first in the file).
 */
export function parseChangelog(changelog: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = [];
  let current: { version: string; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const notes = current.lines.join("\n").trim();
    if (notes) releases.push({ version: current.version, notes });
  };
  for (const line of (changelog ?? "").replace(/\r\n/g, "\n").split("\n")) {
    const heading = CHANGELOG_VERSION_HEADING.exec(line);
    if (heading) {
      flush();
      current = { version: heading[1], lines: [] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  flush();
  return releases;
}

/**
 * Releases installed after `fromVersion` and up to `toVersion`, newest first.
 * @param releases Parsed changelog sections.
 * @param fromVersion Version the user is running.
 * @param toVersion Version being installed or now running.
 * @returns Matching releases; empty when the range has nothing newer.
 */
export function selectReleaseRange(
  releases: ChangelogRelease[],
  fromVersion: string,
  toVersion: string,
): ChangelogRelease[] {
  return releases
    .filter(
      (release) =>
        compareVersions(release.version, fromVersion) > 0 &&
        compareVersions(release.version, toVersion) <= 0,
    )
    .sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * CHANGELOG.md URL for a tagged release.
 * @param version Target version, with or without the leading "v".
 * @returns The raw changelog URL for that tag.
 */
export function changelogUrl(version: string): string {
  return `https://raw.githubusercontent.com/warpforgehq/warpforge/v${version.replace(/^v/, "")}/CHANGELOG.md`;
}

/**
 * Downloads and parses the changelog for a release tag.
 * @param version Target version, with or without the leading "v".
 * @returns Parsed release sections.
 */
export async function fetchChangelog(version: string): Promise<ChangelogRelease[]> {
  const response = await fetch(changelogUrl(version));
  if (!response.ok) throw new Error(`Release notes are unavailable (${response.status})`);
  const releases = parseChangelog(await response.text());
  if (releases.length === 0) throw new Error("The changelog has no release notes");
  return releases;
}

/** One release in a "What's new" history, newest first. */
export interface ReleaseHistoryEntry {
  version: string;
  notes: string;
}

/**
 * Loads every release between two versions, falling back to the update feed's
 * notes for the target when the changelog cannot be read.
 * @param fromVersion Version the user ran before the update, when known.
 * @param toVersion Version being installed or now running.
 * @param fallbackNotes Notes published with the update feed for `toVersion`.
 * @returns Releases to show, newest first; always at least the target.
 */
export async function loadReleaseHistory(
  fromVersion: string | undefined,
  toVersion: string,
  fallbackNotes?: string,
): Promise<ReleaseHistoryEntry[]> {
  const target = toVersion.replace(/^v/, "");
  try {
    const releases = await fetchChangelog(target);
    const range = fromVersion
      ? selectReleaseRange(releases, fromVersion, target)
      : releases.filter((release) => compareVersions(release.version, target) === 0);
    if (range.length > 0) return range;
  } catch {
    // Offline or an unreadable changelog: show the notes that came with the update.
  }
  return [{ version: target, notes: fallbackNotes ?? "" }];
}
