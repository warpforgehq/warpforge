const REPO_API = "https://api.github.com/repos/warpforgehq/warpforge";

/**
 * The repository's stars, read once at build time.
 * @returns GitHub's own abbreviation ("999", "1.2k"), or null when the build is offline or rate-limited.
 */
export async function starCount(): Promise<string | null> {
  try {
    const res = await fetch(REPO_API, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return null;
    const { stargazers_count: count } = (await res.json()) as { stargazers_count?: unknown };
    if (typeof count !== "number" || !Number.isFinite(count)) return null;
    return count < 1000 ? String(count) : `${Math.round(count / 100) / 10}k`;
  } catch {
    return null;
  }
}
