import type { GitRoot } from "../../protocol";
import { buildChangesRoot } from "./changesTree";
import { repoKey, type RepoChanges } from "./repoKeys";
import type { Node } from "./treeUtils";

/**
 * Root of the rail's tree when the task has sibling repositories: a node per
 * repository with changes, in rail order, then one folded node for the rest.
 * Leaf paths are rail-wide keys (see `repoKey`).
 * @param repos Repositories in rail order, the task's own first.
 * @param roots Nested git roots of the task's own checkout.
 * @param flat Lists files without folders.
 * @returns The tree root.
 */
export function buildRepoRoot(repos: RepoChanges[], roots: GitRoot[], flat: boolean): Node {
  const children = new Map<string, Node>();
  const clean: RepoChanges[] = [];
  repos.forEach((entry, order) => {
    if (entry.files.length === 0) {
      clean.push(entry);
      return;
    }
    const inner = buildChangesRoot({
      files: entry.files,
      flat,
      project: entry.name,
      roots: entry.repo === null ? roots : [],
      untrackedAvailable: entry.untrackedAvailable,
      untrackedPaths: entry.untrackedPaths,
    });
    children.set(entry.name, {
      children: rekey(inner, entry.repo).children,
      name: entry.name,
      order,
      repo: { branch: entry.branch, count: entry.files.length },
    });
  });
  if (clean.length > 0) {
    const name =
      clean.length === 1 ? "1 repo without changes" : `${clean.length} repos without changes`;
    children.set(name, {
      children: new Map(
        clean.map((entry) => [
          entry.name,
          {
            children: new Map(),
            cleanRepo: { branch: entry.branch, error: entry.error },
            name: entry.name,
          },
        ]),
      ),
      clean: true,
      name,
      order: repos.length,
    });
  }
  return { children, name: "" };
}

function rekey(node: Node, repo: string | null): Node {
  if (repo === null) return node;
  const children = new Map([...node.children].map(([name, child]) => [name, rekey(child, repo)]));
  return {
    ...node,
    children,
    path: node.path === undefined ? undefined : repoKey(repo, node.path),
  };
}
