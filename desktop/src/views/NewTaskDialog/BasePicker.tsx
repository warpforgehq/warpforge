import { useQuery } from "@tanstack/react-query";
import { ChevronDown, GitFork } from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "@/lib/utils";
import {
  pickableBranches,
  pickableRemotes,
  sameWorktreeBase,
  worktreeBaseLabel,
} from "@/lib/worktreeBase";

import { daemon } from "../../daemon";
import type { GitBranchList, WorktreeBase } from "../../protocol";
import { BRANCH_CHIP } from "./chips";
import { SearchMenu, type SearchMenuRow } from "./SearchMenu";

type Tab = "new" | "existing" | "pr";

const TABS: { id: Tab; label: string }[] = [
  { id: "new", label: "New branch" },
  { id: "existing", label: "Existing branch" },
  { id: "pr", label: "Pull request" },
];

function tabOf(value: WorktreeBase | null): Tab {
  if (value?.kind === "existing") return "existing";
  if (value?.kind === "pullRequest") return "pr";
  return "new";
}

/**
 * Where the task's worktree starts: a new branch (from the current branch,
 * another local branch, or origin's latest), an existing branch, or a pull
 * request's branch. One control, so New Task keeps a single row of chips.
 */
export function BasePicker({
  branches,
  onChange,
  project,
  value,
}: {
  branches: GitBranchList | undefined;
  onChange: (next: WorktreeBase | null) => void;
  project: string;
  value: WorktreeBase | null;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>(tabOf(value));
  const current = branches?.current ?? null;

  const pulls = useQuery({
    enabled: open && tab === "pr" && !!project,
    queryFn: () => daemon.listPulls(project, { limit: 50 }),
    queryKey: ["pulls", "worktreeBase", project],
    staleTime: 30_000,
  });

  const rows = useMemo<SearchMenuRow<WorktreeBase | null>[]>(() => {
    const local = pickableBranches(branches);
    if (tab === "new") {
      return [
        {
          hint: current ?? undefined,
          key: "current",
          label: "Current branch",
          value: null,
        },
        {
          hint: "fetches first",
          key: "origin",
          label: "Latest from origin",
          value: { kind: "origin" },
        },
        ...local
          .filter((branch) => branch !== current)
          .map((branch) => ({
            key: "b:" + branch,
            label: branch,
            value: { kind: "branch", name: branch } as WorktreeBase,
          })),
      ];
    }
    if (tab === "existing") {
      return [
        ...local.map((branch) => ({
          disabled: branch === current,
          hint: branch === current ? "checked out in the project" : undefined,
          key: "e:" + branch,
          label: branch,
          value: { branch, kind: "existing" } as WorktreeBase,
        })),
        ...pickableRemotes(branches).map((ref) => ({
          key: "r:" + ref,
          label: ref,
          value: { branch: ref, kind: "existing" } as WorktreeBase,
        })),
      ];
    }
    return (pulls.data ?? []).map((pr) => ({
      hint: pr.headRefName,
      key: "pr:" + pr.number,
      label: "#" + pr.number + " " + pr.title,
      value: { kind: "pullRequest", number: pr.number } as WorktreeBase,
    }));
  }, [branches, current, pulls.data, tab]);

  const empty = (searching: boolean) => {
    if (tab === "pr" && pulls.isLoading) return "Loading pull requests…";
    if (tab === "pr" && pulls.error) {
      return pulls.error instanceof Error ? pulls.error.message : String(pulls.error);
    }
    if (searching || rows.length > 0) return "No matches";
    return tab === "pr" ? "No open pull requests" : "No other branches";
  };

  return (
    <SearchMenu
      rows={rows}
      isSelected={(candidate) => sameWorktreeBase(candidate, value)}
      onSelect={onChange}
      placeholder={tab === "pr" ? "Search pull requests" : "Search branches"}
      empty={empty}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setTab(tabOf(value));
      }}
      trigger={
        <button
          type="button"
          aria-label="Worktree base"
          title="Where the worktree starts"
          className={BRANCH_CHIP}
        >
          <GitFork aria-hidden className="size-3 shrink-0" />
          <span className="max-w-48 truncate">{worktreeBaseLabel(value, current)}</span>
          <ChevronDown aria-hidden className="size-3 shrink-0 opacity-60" />
        </button>
      }
      renderHeader={(resetSearch) => (
        <div role="tablist" aria-label="Start from" className="flex gap-0.5 border-b p-1">
          {TABS.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              role="tab"
              aria-selected={tab === candidate.id}
              onClick={() => {
                setTab(candidate.id);
                resetSearch();
              }}
              className={cn(
                "h-6 flex-1 rounded px-1.5 text-[12px] transition-colors",
                tab === candidate.id
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {candidate.label}
            </button>
          ))}
        </div>
      )}
    />
  );
}
