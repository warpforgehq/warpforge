import { useMemo, useState } from "react";

import { daemon } from "../../daemon";
import type { FileDiff } from "../../protocol";
import { splitKey } from "./repoKeys";
import { reportGitFailure } from "./reportGitFailure";

/**
 * Rejects every hunk of the given files, each in its own repository.
 * @param taskId Task the files belong to.
 * @param keys Rail-wide file keys.
 * @param filesByKey The files' diffs, by key.
 * @returns Resolves once every request settled.
 */
export function rollbackFiles(
  taskId: string,
  keys: Iterable<string>,
  filesByKey: Map<string, FileDiff>,
): Promise<unknown[]> {
  return Promise.all(
    [...keys].flatMap((key) => {
      const file = filesByKey.get(key);
      if (!file) return [];
      const { repo, path } = splitKey(key);
      const indices = file.status === "added" ? [0] : file.hunks.map((_, i) => i).reverse();
      return indices.map((hunkIndex) =>
        daemon.request("diff.resolveHunk", {
          file: path,
          hunk_index: hunkIndex,
          repo: repo ?? undefined,
          resolution: "reject",
          task_id: taskId,
        }),
      );
    }),
  );
}

/**
 * The toolbar's actions on checked files: shelve silently (the task's own
 * repository only) and the two-click rollback.
 * @param taskId Task the files belong to.
 * @param staged Checked file keys.
 * @param allPaths Every file key, so a changed list disarms the rollback.
 * @param filesByKey The files' diffs, by key.
 * @param onRefresh Reloads the changes afterwards.
 * @returns Busy flags, the armed state and the two actions.
 */
export function useCheckedActions({
  taskId,
  staged,
  allPaths,
  filesByKey,
  onRefresh,
}: {
  taskId: string;
  staged: Set<string>;
  allPaths: string[];
  filesByKey: Map<string, FileDiff>;
  onRefresh: () => void;
}) {
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [rollbackConfirmation, setRollbackConfirmation] = useState<string | null>(null);
  const [shelveBusy, setShelveBusy] = useState(false);
  const ownChecked = useMemo(
    () => [...staged].filter((key) => splitKey(key).repo === null),
    [staged],
  );

  const selectionKey = useMemo(
    () => `${allPaths.join("\0")}\n${[...staged].sort().join("\0")}`,
    [allPaths, staged],
  );
  const rollbackConfirm = rollbackConfirmation === selectionKey;
  const canRollback = !rollbackBusy && staged.size > 0;

  const shelveSilently = async () => {
    if (shelveBusy || ownChecked.length === 0) {
      return;
    }
    setShelveBusy(true);
    try {
      await daemon.request("shelf.create", { name: "", paths: ownChecked, task_id: taskId });
      onRefresh();
    } catch (e) {
      reportGitFailure("Could not shelve the selected changes", e);
    } finally {
      setShelveBusy(false);
    }
  };

  const rollbackChecked = async () => {
    if (!canRollback) {
      return;
    }
    if (!rollbackConfirm) {
      setRollbackConfirmation(selectionKey);
      return;
    }
    setRollbackBusy(true);
    try {
      await rollbackFiles(taskId, staged, filesByKey);
      setRollbackConfirmation(null);
      onRefresh();
    } catch (e) {
      reportGitFailure("Could not roll back the selected changes", e);
    } finally {
      setRollbackBusy(false);
    }
  };

  return {
    canRollback,
    rollbackChecked,
    rollbackConfirm,
    shelveDisabled: shelveBusy || ownChecked.length === 0,
    shelveSilently,
  };
}
