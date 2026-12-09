import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { FileCheck2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";

import { EmptyState } from "@/components/ui/empty-state";
import { PaneHeader } from "@/components/workspace";
import { cn } from "@/lib/utils";

import { useContextMenu } from "../../hooks/useContextMenu";
import type { FileDiff, GitIgnoredFiles } from "../../protocol";
import { daemonQuery } from "../../query";
import { ignoredSectionState } from "./changesTree";
import { CommitBox } from "./CommitBox";
import { CommitToolbar } from "./CommitToolbar";
import { FileTreeRow } from "./FileTreeRow";
import { IgnoredFiles } from "./IgnoredFiles";
import { bandInset, slotStarts, stickyBand } from "./repoBand";
import { repoKey, splitKey, type RepoChanges } from "./repoKeys";
import { RepoTreeRow } from "./RepoTreeRow";
import { useChangesContextMenu } from "./useChangesContextMenu";
import { useChangesTree } from "./useChangesTree";
import { useCheckedActions } from "./useCheckedActions";
import { useCommitForm } from "./useCommitForm";

/**
 * The Commit tab of the Changes rail: changed files grouped into "Changes"
 * and "Unversioned Files" (once per git root when a project holds several),
 * with per-file and per-folder staging checkboxes, +adds/-dels counts, an
 * ignored files toggle, and an inline commit box. Clicking a file selects it
 * in the diff view. A task with sibling repositories gets one tree with a
 * row per repository, and one commit box that commits per repository.
 *
 * Performance: the tree is flattened into a virtual list — only visible rows
 * are mounted in the DOM, so 900+ files render without jank.
 */

/** One tree row's height; the rail's skeleton reserves the same slot. */
export const ROW_HEIGHT = 28;

export function CommitPane({
  project,
  branch,
  files,
  untrackedPaths,
  untrackedAvailable,
  siblings,
  selected,
  onSelect,
  taskId,
  onOpenFile,
  onShelveRequest,
  onStashRequest,
  commitExpanded: controlledCommitExpanded,
  onCommitExpandedChange,
  onCommitted,
  onRefresh,
}: {
  project: string;
  /** The task's branch, shown on its repository row. */
  branch?: string | null;
  files: FileDiff[];
  /** Paths within `files` that git does not track yet. */
  untrackedPaths: string[];
  /** False when the untracked scan could not complete — the rail says so
   * instead of implying the project has no unversioned files. */
  untrackedAvailable: boolean;
  /** Sibling repositories in snapshot order; undefined when the task has none.
   * With it, rows are keyed by `repoKey` and grouped under repository rows. */
  siblings?: RepoChanges[];
  /** Selected file key. */
  selected: string | null;
  /** Opens a file key in the diff view. */
  onSelect: (key: string) => void;
  taskId: string;
  /** Open an ignored file for reading (it has no diff). Falls back to
   * `onSelect` when absent. */
  onOpenFile?: (path: string) => void;
  /** Open the Shelve dialog for these paths. */
  onShelveRequest?: (paths: string[]) => void;
  /** Open the Stash dialog for these paths. */
  onStashRequest?: (paths: string[]) => void;
  commitExpanded?: boolean;
  onCommitExpandedChange?: (expanded: boolean) => void;
  onCommitted: () => void;
  onRefresh: () => void;
}) {
  const primary = useMemo<RepoChanges>(
    () => ({ branch, files, name: project, repo: null, untrackedAvailable, untrackedPaths }),
    [branch, files, project, untrackedAvailable, untrackedPaths],
  );
  const repos = useMemo(() => [primary, ...(siblings ?? [])], [primary, siblings]);
  const filesByPath = useMemo(
    () => new Map(repos.flatMap((r) => r.files.map((f) => [repoKey(r.repo, f.path), f] as const))),
    [repos],
  );
  const allPaths = useMemo(() => [...filesByPath.keys()], [filesByPath]);
  const allUntracked = useMemo(
    () => repos.flatMap((r) => r.untrackedPaths.map((p) => repoKey(r.repo, p))),
    [repos],
  );
  const untrackedKeys = useMemo(() => new Set(allUntracked), [allUntracked]);
  const [staged, setStaged] = useState<Set<string>>(() => new Set(allPaths));
  const [localCommitExpanded, setLocalCommitExpanded] = useState(true);
  const commitExpanded = controlledCommitExpanded ?? localCommitExpanded;
  const setCommitExpanded = (expanded: boolean) => {
    setLocalCommitExpanded(expanded);
    onCommitExpandedChange?.(expanded);
  };
  const [showIgnored, setShowIgnored] = useState(false);
  const [groupBy, setGroupBy] = useState<"directory" | "flat">("directory");
  const openContextMenu = useContextMenu();
  const scrollRef = useRef<HTMLDivElement>(null);

  // Ignored files are their own cheap read (`git.ignored` runs one
  // `ls-files`): the toggle must not recompute the full diff, which on a
  // large repo means re-parsing every tracked+untracked hunk.
  const ignoredQuery = useQuery({
    enabled: showIgnored,
    queryFn: daemonQuery<GitIgnoredFiles>("git.ignored", { task_id: taskId }),
    queryKey: ["gitIgnored", taskId],
  });
  const ignoredFiles = ignoredQuery.data?.ignored ?? [];
  // No data and a dead request (not merely pending) also means the scan
  // never ran — say so instead of implying the repo ignores nothing.
  const ignoredAvailable = ignoredQuery.data?.available ?? !ignoredQuery.isError;
  const ignoredTruncated = ignoredQuery.data?.truncated ?? false;
  const ignoredState = ignoredSectionState(
    showIgnored,
    ignoredQuery.isPending,
    ignoredFiles,
    ignoredAvailable,
  );

  const { rows, openFolders, toggleFolder, expandAll, collapseAll } = useChangesTree({
    flat: groupBy === "flat",
    primary,
    siblings,
    taskId,
  });

  // Re-sync selection as the diff's file set changes (keep prior choices). A
  // repository whose diff lands after mount starts fully checked, as the
  // task's own files do on first render.
  const seenRepos = useRef(new Set(repos.map((r) => r.repo)));
  useEffect(() => {
    const fresh = new Set(repos.map((r) => r.repo).filter((r) => !seenRepos.current.has(r)));
    for (const repo of fresh) seenRepos.current.add(repo);
    setStaged((prev) => {
      const next = new Set(
        allPaths.filter((p) => prev.has(p) || prev.size === 0 || fresh.has(splitKey(p).repo)),
      );
      if (next.size === prev.size && [...next].every((path) => prev.has(path))) {
        return prev;
      }
      return next;
    });
  }, [allPaths, repos]);

  // Band rows are taller than file rows. A fresh `getItemKey` per tree makes
  // the virtualizer re-read every size, which `estimateSize` alone does not.
  const starts = useMemo(() => slotStarts(rows, ROW_HEIGHT), [rows]);
  const getItemKey = useCallback((index: number) => rows[index].key, [rows]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    estimateSize: (index) => starts[index + 1] - starts[index],
    getItemKey,
    getScrollElement: () => scrollRef.current,
    overscan: 20,
  });
  const scrollOffset = virtualizer.scrollOffset ?? 0;
  const sticky = siblings ? stickyBand(rows, starts, scrollOffset) : null;

  const openGroupMenu = useCallback(
    (e: MouseEvent) => {
      openContextMenu({
        at: { x: e.clientX, y: e.clientY },
        items: [
          {
            type: "item",
            id: "by-directory",
            label: `${groupBy === "directory" ? "✓ " : ""}Directory`,
          },
          { type: "item", id: "by-flat", label: `${groupBy === "flat" ? "✓ " : ""}Flat` },
        ],
        handlers: new Map<string, () => void>([
          ["by-directory", () => setGroupBy("directory")],
          ["by-flat", () => setGroupBy("flat")],
        ]),
      });
    },
    [groupBy, openContextMenu],
  );

  // NOTE: no ⌘+/⌘- shortcuts here on purpose — those are taken globally
  // by UI font-size zoom, and hijacking them inside the rail would fight it.

  const toggle = useCallback((paths: string[], on: boolean) => {
    setStaged((prev) => {
      const next = new Set(prev);
      for (const p of paths) {
        if (on) {
          next.add(p);
        } else {
          next.delete(p);
        }
      }
      return next;
    });
  }, []);

  const handleContextMenu = useChangesContextMenu({
    filesByPath,
    onRefresh,
    onSelect,
    onShelve: onShelveRequest,
    onStash: onStashRequest,
    staged,
    taskId,
    toggle,
    untrackedPaths: allUntracked,
  });

  const form = useCommitForm({ allPaths, onCommitted, repos, staged, taskId });
  const actions = useCheckedActions({
    allPaths,
    filesByKey: filesByPath,
    onRefresh,
    staged,
    taskId,
  });

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <PaneHeader
        leading={
          <CommitToolbar
            groupBy={groupBy}
            onExpandAll={expandAll}
            onCollapseAll={collapseAll}
            onGroupMenu={openGroupMenu}
            onShelve={() => void actions.shelveSilently()}
            shelveDisabled={actions.shelveDisabled}
            onRefresh={onRefresh}
            rollbackConfirm={actions.rollbackConfirm}
            rollbackDisabled={!actions.canRollback}
            onRollback={() => void actions.rollbackChecked()}
            showIgnored={showIgnored}
            onToggleIgnored={() => setShowIgnored((on) => !on)}
          />
        }
      />
      <div className="flex h-8 items-center gap-2 border-b border-rule bg-secondary/55 px-3 text-[13px] text-muted-foreground">
        <input
          aria-label="Stage all files"
          type="checkbox"
          checked={staged.size === allPaths.length && allPaths.length > 0}
          disabled={allPaths.length === 0}
          ref={(el) => {
            if (el) el.indeterminate = staged.size > 0 && staged.size < allPaths.length;
          }}
          onChange={(e) => setStaged(e.target.checked ? new Set(allPaths) : new Set())}
          className="size-3 accent-primary"
        />
        <span className="tnum">
          {staged.size}/{allPaths.length} files
        </span>
      </div>

      {!untrackedAvailable && (
        <p className="border-b border-rule px-3 py-1.5 text-[13px] text-warn">
          Unversioned files unavailable.
        </p>
      )}

      <div
        ref={scrollRef}
        className={cn("min-h-0 flex-1 overflow-auto pb-1.5", !siblings && "pt-1.5")}
      >
        {sticky && (
          <div className="sticky left-0 top-0 z-10 h-0">
            <RepoTreeRow
              row={rows[sticky.index]}
              top={sticky.top}
              flush
              staged={staged}
              openFolders={openFolders}
              onToggle={toggle}
              onToggleFolder={(fk) => {
                toggleFolder(fk);
                const band = sticky.index;
                virtualizer.scrollToOffset(starts[band] + bandInset(band, rows[band].node));
              }}
            />
          </div>
        )}
        {rows.length === 0 ? (
          <EmptyState compact icon={FileCheck2} title="No changes" />
        ) : (
          <div className="relative w-max min-w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((vi) => {
              const row = rows[vi.index];
              return (
                <FileTreeRow
                  key={vi.key}
                  row={row}
                  vi={vi}
                  staged={staged}
                  untracked={untrackedKeys}
                  selected={selected}
                  openFolders={openFolders}
                  onToggle={toggle}
                  onToggleFolder={toggleFolder}
                  onSelect={onSelect}
                  onContextMenu={handleContextMenu}
                />
              );
            })}
          </div>
        )}

        <IgnoredFiles
          state={ignoredState}
          files={ignoredFiles}
          truncated={ignoredTruncated}
          selected={selected}
          onSelect={onSelect}
          onOpenFile={onOpenFile}
        />
      </div>

      {allPaths.length > 0 && (
        <CommitBox
          commitExpanded={commitExpanded}
          setCommitExpanded={setCommitExpanded}
          stagedSize={staged.size}
          message={form.message}
          setMessage={form.setMessage}
          amend={form.amend}
          amendDisabledReason={form.amendDisabledReason}
          setAmend={(v) => void form.toggleAmend(v)}
          busy={form.busy}
          generating={form.generating}
          canCommit={form.canCommit}
          commitLabel={form.commitLabel}
          onCommit={form.commit}
          onGenerate={form.generateMessage}
        />
      )}
    </div>
  );
}
