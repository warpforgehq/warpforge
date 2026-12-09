import type { VirtualItem } from "@tanstack/react-virtual";
import { ChevronRight } from "lucide-react";
import type { MouseEvent } from "react";

import { FILE_STATUS_TONE } from "@/lib/fileStatusTone";
import { cn } from "@/lib/utils";

import { CHANGES_LABEL, UNVERSIONED_LABEL } from "./changesTree";
import { bandInset } from "./repoBand";
import { splitKey } from "./repoKeys";
import { RepoTreeRow } from "./RepoTreeRow";
import { leaves, type FlatRow } from "./treeUtils";

interface FileTreeRowProps {
  row: FlatRow;
  vi: VirtualItem;
  staged: Set<string>;
  /** File keys git does not track yet. */
  untracked: Set<string>;
  selected: string | null;
  openFolders: Set<string>;
  onToggle: (paths: string[], on: boolean) => void;
  onToggleFolder: (fk: string) => void;
  onSelect: (path: string) => void;
  onContextMenu: (e: MouseEvent, row: FlatRow) => void;
}

export function FileTreeRow({
  row,
  vi,
  staged,
  untracked,
  selected,
  openFolders,
  onToggle,
  onToggleFolder,
  onSelect,
  onContextMenu,
}: FileTreeRowProps) {
  const pad = { paddingLeft: `${row.depth * 12 + 8}px` };

  if (row.node.repo || row.node.clean || row.node.cleanRepo) {
    return (
      <RepoTreeRow
        row={row}
        top={vi.start + bandInset(vi.index, row.node)}
        flush={vi.index === 0}
        staged={staged}
        openFolders={openFolders}
        onToggle={onToggle}
        onToggleFolder={onToggleFolder}
      />
    );
  }

  if (row.node.path) {
    const st = row.node.stat!;
    const status = untracked.has(row.node.path) ? "unversioned" : st.status;
    const on = staged.has(row.node.path);
    return (
      <div
        key={vi.key}
        // w-max + min-w-full: the row grows with its content and the rail
        // scrolls horizontally instead of clipping long paths and counts.
        className={cn(
          "group absolute left-0 top-0 flex h-7 w-max min-w-full items-center gap-1.5 pr-2 text-[13px] select-none",
          selected === row.node.path ? "bg-secondary text-foreground" : "hover:bg-secondary/50",
        )}
        style={{ ...pad, transform: `translateY(${vi.start}px)` }}
        onContextMenu={(e) => onContextMenu(e, row)}
      >
        <input
          aria-label={`Stage ${splitKey(row.node.path).path}`}
          type="checkbox"
          checked={on}
          onChange={() => onToggle([row.node.path!], !on)}
          className="size-3 shrink-0 accent-primary"
        />
        <button
          type="button"
          onClick={() => onSelect(row.node.path!)}
          title={`${splitKey(row.node.path).path}, ${status}`}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <span
            className={cn(
              "truncate",
              FILE_STATUS_TONE[status],
              status === "deleted" && "line-through",
            )}
          >
            {row.node.name}
            <span className="sr-only">, {status}</span>
          </span>
          <span className="tnum ml-auto shrink-0 font-mono text-[11px]">
            {st.adds > 0 && <span className="text-ok">+{st.adds}</span>}
            {st.adds > 0 && st.dels > 0 && " "}
            {st.dels > 0 && <span className="text-destructive">-{st.dels}</span>}
          </span>
        </button>
      </div>
    );
  }

  const paths = leaves(row.node);
  const folderStaged = paths.filter((p) => staged.has(p)).length;
  const state = folderStaged === 0 ? "off" : folderStaged === paths.length ? "on" : "some";
  const isOpen = openFolders.has(row.fKey!);
  const isGroup = row.node.name === CHANGES_LABEL || row.node.name === UNVERSIONED_LABEL;
  return (
    <div
      key={vi.key}
      className="absolute left-0 top-0 flex h-7 w-max min-w-full items-center gap-1.5 pr-2 text-[13px] text-muted-foreground select-none"
      style={{ ...pad, transform: `translateY(${vi.start}px)` }}
      onContextMenu={(e) => onContextMenu(e, row)}
    >
      <input
        aria-label={`Stage ${row.node.name}`}
        type="checkbox"
        checked={state === "on"}
        ref={(el) => {
          if (el) el.indeterminate = state === "some";
        }}
        onChange={() => onToggle(paths, state !== "on")}
        className="size-3 shrink-0 accent-primary"
      />
      <button
        type="button"
        onClick={() => onToggleFolder(row.fKey!)}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1 text-left hover:text-foreground",
          isGroup && "text-[12px] font-medium",
          row.node.suffix !== undefined && "font-semibold text-foreground",
        )}
      >
        <ChevronRight
          className={cn("size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")}
        />
        <span className="truncate">{row.node.name}</span>
        <span className="ml-1 shrink-0 text-[11px] text-muted-foreground/70">
          {paths.length} files
        </span>
        {row.node.suffix && (
          <span className="ml-1 shrink-0 font-mono text-[11px] text-muted-foreground/70">
            {row.node.suffix}
          </span>
        )}
      </button>
    </div>
  );
}
