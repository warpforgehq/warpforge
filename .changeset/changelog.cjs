// Release notes are read by users in the app's What's new view, so each entry
// is the changeset text plus a link to its pull request — no commit hash, no
// author credit.
const { getInfo } = require("@changesets/get-github-info");

/**
 * Finds the pull request a changeset arrived in.
 * @param {string | undefined} commit the commit that added the changeset
 * @param {string | undefined} repo the GitHub repository, "owner/name"
 * @returns {Promise<string>} a " ([#n](url))" suffix, or "" when unknown
 */
async function pullRequestLink(commit, repo) {
  if (!commit || !repo) return "";
  try {
    const { pull } = await getInfo({ repo, commit });
    return pull ? ` ([#${pull}](https://github.com/${repo}/pull/${pull}))` : "";
  } catch {
    return "";
  }
}

/**
 * One release-note entry: the changeset's first line with its pull request,
 * then the rest of the text indented under it.
 * @param {{ summary: string, commit?: string }} changeset the changeset
 * @param {string} _type the bump type
 * @param {{ repo?: string } | null} options the changelog options from config.json
 * @returns {Promise<string>} the markdown entry
 */
async function getReleaseLine(changeset, _type, options) {
  const [first, ...rest] = changeset.summary.trim().split("\n");
  const link = await pullRequestLink(changeset.commit, options?.repo);
  const body = rest.map((line) => (line.trim() ? `  ${line.trimEnd()}` : "")).join("\n");
  return `\n\n- ${first.trim()}${link}${body ? `\n${body}` : ""}`;
}

/**
 * The app is a single package, so dependency bumps get no entry.
 * @returns {Promise<string>} always empty
 */
async function getDependencyReleaseLine() {
  return "";
}

module.exports = { default: { getReleaseLine, getDependencyReleaseLine } };
