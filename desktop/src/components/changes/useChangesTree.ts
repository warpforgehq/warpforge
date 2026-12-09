import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { GitRoots } from "../../protocol";
import { daemonQuery } from "../../query";
import { buildChangesRoot, CHANGES_LABEL, UNVERSIONED_LABEL } from "./changesTree";
import type { RepoChanges } from "./repoKeys";
import { buildRepoRoot } from "./repoTree";
import { collectFolderKeys, flattenNode, folderKey, type FlatRow, type Node } from "./treeUtils";

/** Top-level keys opened when a node first appears: a repository row opens
 *  with its Changes / Unversioned groups; the clean-repos fold stays shut. */
function initialKeys(node: Node): string[] {
  if (node.clean) return [];
  const keys = [node.name];
  if (node.repo) {
    for (const child of node.children.values()) {
      if (child.name === CHANGES_LABEL || child.name === UNVERSIONED_LABEL) {
        keys.push(folderKey(node.name, child.name));
      }
    }
  }
  return keys;
}

/**
 * The Commit tab's tree: one repository's sections, or with sibling
 * repositories a node per repository that has changes.
 * @param taskId Task whose checkout is shown.
 * @param primary The task's own repository.
 * @param siblings Sibling repositories in snapshot order; undefined without any.
 * @param flat Lists files without folders.
 * @returns Visible rows and folder controls.
 */
export function useChangesTree({
  taskId,
  primary,
  siblings,
  flat,
}: {
  taskId: string;
  primary: RepoChanges;
  siblings?: RepoChanges[];
  flat: boolean;
}) {
  // A project can hold more than one checkout (nested repos). One root keeps
  // the flat tree; several group the files under a node per root.
  const rootsQuery = useQuery({
    queryFn: daemonQuery<GitRoots>("git.roots", { task_id: taskId }),
    queryKey: ["gitRoots", taskId],
  });
  const roots = useMemo(() => rootsQuery.data?.roots ?? [], [rootsQuery.data]);

  const root = useMemo(
    () =>
      siblings
        ? buildRepoRoot([primary, ...siblings], roots, flat)
        : buildChangesRoot({
            files: primary.files,
            flat,
            project: primary.name,
            roots,
            untrackedAvailable: primary.untrackedAvailable,
            untrackedPaths: primary.untrackedPaths,
          }),
    [flat, primary, roots, siblings],
  );

  // Small change sets: expand all folders. Large ones: only the top-level
  // group nodes, so a big diff still opens instantly.
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => {
    const all = new Set<string>();
    collectFolderKeys(root, "", all);
    for (const child of root.children.values()) {
      if (child.clean) all.delete(child.name);
    }
    if (primary.files.length <= 50) {
      return all;
    }
    return new Set([...root.children.values()].flatMap(initialKeys));
  });

  // Group nodes arrive after the first render (the roots read and the diffs
  // land separately), so open each one the first time it shows up — without
  // reopening a group the user has since collapsed.
  const autoOpened = useRef<Set<string>>(new Set());
  useEffect(() => {
    const fresh = [...root.children.values()].filter(
      (child) => !autoOpened.current.has(child.name),
    );
    if (fresh.length === 0) {
      return;
    }
    for (const child of fresh) {
      autoOpened.current.add(child.name);
    }
    setOpenFolders((prev) => new Set([...prev, ...fresh.flatMap(initialKeys)]));
  }, [root]);

  const rows = useMemo(() => {
    const out: FlatRow[] = [];
    flattenNode(root, 0, "", openFolders, out);
    return out;
  }, [root, openFolders]);

  const toggleFolder = useCallback((fk: string) => {
    setOpenFolders((prev) => {
      const next = new Set(prev);
      if (next.has(fk)) {
        next.delete(fk);
      } else {
        next.add(fk);
      }
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    const all = new Set<string>();
    collectFolderKeys(root, "", all);
    for (const child of root.children.values()) {
      all.add(child.name);
    }
    setOpenFolders(all);
  }, [root]);

  const collapseAll = useCallback(() => {
    setOpenFolders(new Set());
  }, []);

  return { collapseAll, expandAll, openFolders, rows, toggleFolder };
}
