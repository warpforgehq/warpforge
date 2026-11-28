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
