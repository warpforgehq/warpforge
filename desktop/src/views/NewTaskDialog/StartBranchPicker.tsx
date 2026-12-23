import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, GitBranch } from "lucide-react";
import { useEffect, useMemo } from "react";

import { cn } from "@/lib/utils";
import { pickableBranches } from "@/lib/worktreeBase";

import type { CheckoutTarget, GitBranchList, TaskPullRequest } from "../../protocol";
import { daemonQuery } from "../../query";
import { BRANCH_CHIP, CHIP } from "./chips";
import { SearchMenu, type SearchMenuRow } from "./SearchMenu";

function same(a: CheckoutTarget | null, b: CheckoutTarget | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Short chip label for the branch a task in the project folder starts on.
 * @param value the pick; null keeps the current branch
 * @param current the folder's current branch, null when detached
 * @returns the label
 */
export function startBranchLabel(value: CheckoutTarget | null, current: string | null): string {
  if (!value) return current ?? "Current branch";
  return value.kind === "fresh" ? "New branch" : value.branch;
}

/**
 * The branch a task in the project folder starts on: the current one, a new
 * branch from origin, or another local branch. A pick other than the current
 * branch switches the folder when the task starts. A branch whose pull request
 * is merged shows a warning that starts fresh in one click.
 */
export function StartBranchPicker({
  branches,
  onChange,
  project,
  value,
}: {
  branches: GitBranchList | undefined;
  onChange: (next: CheckoutTarget | null) => void;
  project: string;
  value: CheckoutTarget | null;
}) {
  const current = branches?.current ?? null;
  const local = useMemo(() => pickableBranches(branches), [branches]);

  // A pick the folder has caught up with, or that no longer exists, is stale.
  useEffect(() => {
    if (value?.kind !== "existing" || !branches) return;
    if (value.branch === current || !local.includes(value.branch)) onChange(null);
  }, [branches, current, local, onChange, value]);

  const target = value?.kind === "existing" ? value.branch : value ? null : current;
  const pull = useQuery({
    enabled: !!project && !!target,
    queryFn: daemonQuery<TaskPullRequest | null>("git.branchPull", { project, branch: target }),
    queryKey: ["branchPull", project, target],
    retry: false,
    staleTime: 60_000,
  });
  const merged = pull.data?.state === "merged" ? pull.data : null;

  const rows = useMemo<SearchMenuRow<CheckoutTarget | null>[]>(() => {
    const elsewhere = new Set((branches?.worktrees ?? []).map((held) => held.branch));
    return [
      { hint: current ?? "detached", key: "current", label: "Current branch", value: null },
      {
        hint: "fetches first",
        key: "fresh",
        label: "New branch from origin",
        value: { kind: "fresh" },
      },
      ...local
        .filter((branch) => branch !== current)
        .map((branch) => ({
          disabled: elsewhere.has(branch),
          hint: elsewhere.has(branch) ? "in a worktree" : undefined,
          key: "b:" + branch,
          label: branch,
          value: { branch, kind: "existing" } as CheckoutTarget,
        })),
    ];
  }, [branches, current, local]);

  return (
    <>
      <SearchMenu
        rows={rows}
        isSelected={(candidate) => same(candidate, value)}
        onSelect={onChange}
        placeholder="Search branches"
        empty={() => "No matches"}
        trigger={
          <button
            type="button"
            aria-label="Starting branch"
            title="The branch the task starts on. Another branch switches your project folder when the task starts."
            className={BRANCH_CHIP}
          >
            <GitBranch aria-hidden className="size-3 shrink-0" />
            <span className="max-w-48 truncate">{startBranchLabel(value, current)}</span>
            <ChevronDown aria-hidden className="size-3 shrink-0 opacity-60" />
          </button>
        }
      />
      {merged && target && (
        <button
          type="button"
          className={cn(CHIP, "max-w-full text-warn")}
          title={`Pull request #${merged.number} from ${target} is already merged, so this task would continue old work. Start on a new branch from origin instead.`}
          onClick={() => onChange({ kind: "fresh" })}
        >
          <AlertTriangle aria-hidden className="size-3 shrink-0" />
          <span>PR #{merged.number} merged · Start fresh</span>
        </button>
      )}
    </>
  );
}
