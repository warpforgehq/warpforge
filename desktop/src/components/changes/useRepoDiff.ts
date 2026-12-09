import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import type { TaskDiff, WorkspaceFolderInfo } from "../../protocol";
import { daemonQuery } from "../../query";
import type { RepoChanges } from "./repoKeys";

// The key sits under the task's `["diff", taskId]`, so every refresh of the
// task's diff reaches the snapshot repositories too.
function repoDiffQuery(taskId: string, repo: string | null) {
  return {
    placeholderData: keepPreviousData,
    queryFn: daemonQuery<TaskDiff>("diff.get", { repo, task_id: taskId }),
    queryKey: ["diff", taskId, repo],
    refetchOnWindowFocus: "always" as const,
  };
}

/**
 * The working-tree diff of one snapshot repository.
 * @param taskId Task whose snapshot holds the repository.
 * @param repo Repository path from `workspaceFolders`; null disables the read.
 * @returns The query and a callback that refetches it.
 */
export function useRepoDiff(taskId: string, repo: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({ ...repoDiffQuery(taskId, repo), enabled: repo !== null });
  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["diff", taskId, repo] });
  }, [queryClient, repo, taskId]);
  return { query, refresh };
}

function combineResults(results: { data?: TaskDiff; error: Error | null }[]) {
  return results.map((result) => ({ data: result.data, error: result.error?.message }));
}

/**
 * The changes of every git checkout in a task's snapshot, in snapshot order.
 * A repository still loading is left out; one that failed is listed clean
 * with its error.
 * @param taskId Task whose snapshot is read.
 * @param folders The task's `workspaceFolders`.
 * @returns The sibling repositories, or undefined when the task has none.
 */
export function useSiblingChanges(
  taskId: string,
  folders: WorkspaceFolderInfo[] | undefined,
): RepoChanges[] | undefined {
  const repos = useMemo(() => (folders ?? []).filter((folder) => folder.git), [folders]);
  const results = useQueries({
    combine: combineResults,
    queries: repos.map((folder) => repoDiffQuery(taskId, folder.path)),
  });
  return useMemo(() => {
    if (repos.length === 0) return undefined;
    return repos.flatMap((folder, i): RepoChanges[] => {
      const { data, error } = results[i] ?? {};
      if (data) {
        return [
          {
            branch: data.branch,
            files: data.files,
            name: folder.name,
            repo: folder.path,
            untrackedAvailable: data.untrackedAvailable,
            untrackedPaths: data.untrackedPaths,
          },
        ];
      }
      if (!error) return [];
      const empty = { files: [], untrackedAvailable: true, untrackedPaths: [] };
      return [{ ...empty, error, name: folder.name, repo: folder.path }];
    });
  }, [repos, results]);
}
