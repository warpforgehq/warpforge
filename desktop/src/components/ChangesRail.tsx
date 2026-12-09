import { useEffect, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useBranchNavigation } from "@/views/push/branchNavigation";

import type { FileDiff, WorkspaceFolderInfo } from "../protocol";
import { CommitPane } from "./changes/CommitPane";
import { repoKey, splitKey } from "./changes/repoKeys";
import { ShelfTab } from "./changes/ShelfTab";
import { ShelveDialog } from "./changes/ShelveDialog";
import { StashTab } from "./changes/StashTab";
import { useSiblingChanges } from "./changes/useRepoDiff";

type RailTab = "commits" | "commit" | "shelf" | "stash";

/**
 * Changes rail shell: Commit / Shelf / Stash tabs around the panes that do
 * the work. Shelving is requested from the Commit pane (toolbar button or
 * context menu) and lands the user on the Shelf tab; the Stash tab is a
 * placeholder until stash support lands. A task given sibling repositories
 * groups the Commit tree by repository, the task's own first.
 */
export function ChangesRail({
  commitsPanel,
  project,
  branch,
  workspaceFolders,
  selectedRepo = null,
  onSelectInRepo,
  files,
  untrackedPaths,
  untrackedAvailable,
  selected,
  onSelect,
  taskId,
  onOpenFile,
  commitExpanded,
  onCommitExpandedChange,
  onCommitted,
  onRefresh,
}: {
  commitsPanel?: ReactNode;
  project: string;
  /** The task's current branch, shown on its repository row. */
  branch?: string | null;
  /** The task's snapshot folders; git checkouts join the Commit tree. */
  workspaceFolders?: WorkspaceFolderInfo[];
  /** Repository of the selected file; null when it is the task's own. */
  selectedRepo?: string | null;
  /** Opens a sibling repository's file in the diff view. */
  onSelectInRepo?: (path: string, repo: string) => void;
  files: FileDiff[];
  /** Paths within `files` that git does not track yet. */
  untrackedPaths: string[];
  /** False when the untracked scan could not complete — the rail says so
   * instead of implying the project has no unversioned files. */
  untrackedAvailable: boolean;
  selected: string | null;
  onSelect: (path: string) => void;
  taskId: string;
  /** Open an ignored file for reading (it has no diff). Falls back to
   * `onSelect` when absent. */
  onOpenFile?: (path: string) => void;
  commitExpanded?: boolean;
  onCommitExpandedChange?: (expanded: boolean) => void;
  onCommitted: () => void;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<RailTab>("commit");
  const navigation = useBranchNavigation();
  useEffect(() => {
    if (navigation.taskId === taskId) {
      setTab("commits");
      useBranchNavigation.setState({ taskId: null });
    }
  }, [navigation, taskId]);
  const [bundleDialog, setBundleDialog] = useState<{
    mode: "shelf" | "stash";
    paths: string[];
  } | null>(null);

  const siblings = useSiblingChanges(taskId, workspaceFolders);
  const select = (key: string) => {
    const { repo, path } = splitKey(key);
    if (repo === null) onSelect(path);
    else onSelectInRepo?.(path, repo);
  };
  const primaryPane = (
    <CommitPane
      project={project}
      branch={branch}
      files={files}
      untrackedPaths={untrackedPaths}
      untrackedAvailable={untrackedAvailable}
      siblings={siblings}
      selected={selected === null ? null : repoKey(selectedRepo, selected)}
      onSelect={select}
      taskId={taskId}
      onOpenFile={onOpenFile}
      onShelveRequest={(paths) => setBundleDialog({ mode: "shelf", paths })}
      onStashRequest={(paths) => setBundleDialog({ mode: "stash", paths })}
      commitExpanded={commitExpanded}
      onCommitExpandedChange={onCommitExpandedChange}
      onCommitted={onCommitted}
      onRefresh={onRefresh}
    />
  );

  const tabs: { id: RailTab; label: string }[] = [
    { id: "commits", label: "History" },
    { id: "commit", label: "Commit" },
    { id: "shelf", label: "Shelf" },
    { id: "stash", label: "Stash" },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex items-center gap-1 border-b border-rule px-2 pt-1" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "rounded-t px-2.5 py-1.5 text-[13px] font-medium transition-colors",
              tab === t.id
                ? "bg-secondary/60 text-foreground"
                : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1">
        {tab === "commits" && commitsPanel}
        {tab === "commit" && primaryPane}
        {tab === "shelf" && <ShelfTab taskId={taskId} onRefresh={onRefresh} />}
        {tab === "stash" && <StashTab taskId={taskId} onRefresh={onRefresh} />}
      </div>

      <ShelveDialog
        mode={bundleDialog?.mode ?? "shelf"}
        paths={bundleDialog?.paths ?? null}
        taskId={taskId}
        onClose={() => setBundleDialog(null)}
        onShelved={() => {
          const mode = bundleDialog?.mode ?? "shelf";
          setBundleDialog(null);
          setTab(mode === "shelf" ? "shelf" : "stash");
          onRefresh();
        }}
      />
    </div>
  );
}
