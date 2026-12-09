import { ChevronRight, GitBranch } from "lucide-react";

import { cn } from "@/lib/utils";

import { BAND_HEIGHT, bandBackground } from "./repoBand";
import { leaves, type FlatRow } from "./treeUtils";

function Branch({ branch }: { branch?: string | null }) {
  if (!branch) return null;
  return (
    <span className="flex min-w-0 items-center gap-0.5 font-mono text-[11px] font-normal text-muted-foreground">
      <GitBranch aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{branch}</span>
    </span>
  );
}

const ROW =
  "absolute left-0 top-0 flex w-max min-w-full items-center gap-1.5 pr-2 text-[13px] select-none";
const BAND = `${ROW} border-b border-rule`;

/**
 * A repository band, the folded "repos without changes" band, or a clean
 * repository listed under the fold.
 * @param row The flattened tree row.
 * @param top Offset of the row inside the list.
 * @param flush Drops the band's top border (the first band, or a pinned one).
 * @param staged Checked file keys.
 * @param openFolders Expanded folder keys.
 * @param onToggle Checks or unchecks file keys.
 * @param onToggleFolder Expands or collapses a folder key.
 */
export function RepoTreeRow({
  row,
  top,
  flush,
  staged,
  openFolders,
  onToggle,
  onToggleFolder,
}: {
  row: FlatRow;
  top: number;
  flush: boolean;
  staged: Set<string>;
  openFolders: Set<string>;
  onToggle: (paths: string[], on: boolean) => void;
  onToggleFolder: (fk: string) => void;
}) {
  const { node } = row;
  const transform = `translateY(${top}px)`;
  const isOpen = openFolders.has(row.fKey!);
  const chevron = (
    <ChevronRight
      aria-hidden
      className={cn("size-3.5 shrink-0 transition-transform", isOpen && "rotate-90")}
    />
  );

  if (node.cleanRepo) {
    // Lines the name up one level inside the fold's label, past its chevron.
    const paddingLeft = `${row.depth * 12 + 26}px`;
    return (
      <div className={cn(ROW, "h-7 text-muted-foreground")} style={{ paddingLeft, transform }}>
        <span className="truncate">{node.name}</span>
        <Branch branch={node.cleanRepo.branch} />
        {node.cleanRepo.error && (
          <span title={node.cleanRepo.error} className="text-[11px] text-warn">
            unavailable
          </span>
        )}
      </div>
    );
  }

  const bandStyle = { height: BAND_HEIGHT, paddingLeft: "8px", transform };
  if (node.clean) {
    return (
      <div
        className={cn(BAND, "bg-card text-muted-foreground", !flush && "border-t")}
        style={bandStyle}
      >
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => onToggleFolder(row.fKey!)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-foreground"
        >
          {chevron}
          <span className="truncate">{node.name}</span>
        </button>
      </div>
    );
  }

  const repo = node.repo!;
  const paths = leaves(node);
  const checked = paths.filter((p) => staged.has(p)).length;
  const state = checked === 0 ? "off" : checked === paths.length ? "on" : "some";
  return (
    <div
      className={cn(BAND, "text-foreground", !flush && "border-t")}
      style={{ ...bandStyle, background: bandBackground(node.name) }}
    >
      <button
        type="button"
        aria-label={`${isOpen ? "Collapse" : "Expand"} ${node.name}`}
        aria-expanded={isOpen}
        onClick={() => onToggleFolder(row.fKey!)}
        className="shrink-0 rounded text-muted-foreground hover:text-foreground"
      >
        {chevron}
      </button>
      <input
        aria-label={`Stage ${node.name}`}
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
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        <span className="truncate font-semibold">{node.name}</span>
        <Branch branch={repo.branch} />
        <span className="tnum ml-auto shrink-0 pl-2 text-[11px] text-muted-foreground">
          {repo.count}
        </span>
      </button>
    </div>
  );
}
