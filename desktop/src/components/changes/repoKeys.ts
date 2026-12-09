import type { FileDiff } from "../../protocol";

/**
 * One repository's changes as the Changes rail shows them. `repo` is null for
 * the task's own root and the snapshot path for a sibling.
 */
export interface RepoChanges {
  repo: string | null;
  name: string;
  branch?: string | null;
  files: FileDiff[];
  untrackedPaths: string[];
  untrackedAvailable: boolean;
  /** Set when the repository's diff could not be read. */
  error?: string;
}

const SEPARATOR = "\n";

/**
 * The rail-wide key of a file: the bare path for the task's own root, so a
 * task without siblings keys files exactly as before.
 * @param repo Snapshot path, or null for the task's root.
 * @param path Path relative to that repository.
 * @returns The key used for checkboxes, selection and the context menu.
 */
export function repoKey(repo: string | null, path: string): string {
  return repo === null ? path : `${repo}${SEPARATOR}${path}`;
}

/**
 * Splits a key made by {@link repoKey}.
 * @param key A rail-wide file key.
 * @returns The repository (null for the task's root) and the relative path.
 */
export function splitKey(key: string): { repo: string | null; path: string } {
  const at = key.indexOf(SEPARATOR);
  return at < 0 ? { path: key, repo: null } : { path: key.slice(at + 1), repo: key.slice(0, at) };
}

/**
 * Groups keys by repository, keeping the order `repos` lists them in.
 * @param keys Rail-wide file keys.
 * @param repos Repositories in rail order, the task's root (null) first.
 * @returns One entry per repository that has keys, with relative paths.
 */
export function keysByRepo(
  keys: Iterable<string>,
  repos: (string | null)[],
): { repo: string | null; paths: string[] }[] {
  const groups = new Map<string | null, string[]>(repos.map((repo) => [repo, []]));
  for (const key of keys) {
    const { repo, path } = splitKey(key);
    if (!groups.has(repo)) groups.set(repo, []);
    groups.get(repo)!.push(path);
  }
  return [...groups]
    .filter(([, paths]) => paths.length > 0)
    .map(([repo, paths]) => ({ paths, repo }));
}
