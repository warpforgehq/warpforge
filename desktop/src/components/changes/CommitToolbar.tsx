import {
  Archive,
  Eye,
  EyeOff,
  FolderTree,
  FoldVertical,
  RefreshCw,
  Undo2,
  UnfoldVertical,
} from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { cn } from "@/lib/utils";

const ICON_BUTTON = "rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground";

function ToolButton({
  label,
  title = label,
  onClick,
  disabled,
  pressed,
  className,
  children,
}: {
  label: string;
  title?: string;
  onClick: (e: MouseEvent) => void;
  disabled?: boolean;
  pressed?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(ICON_BUTTON, className)}
    >
      {children}
    </button>
  );
}

/**
 * Icon row above the Commit tab's tree. Shelving and the ignored-files toggle
 * are left out when their handlers are absent (sibling repositories).
 * @param groupBy Current tree grouping.
 * @param onExpandAll Opens every folder.
 * @param onCollapseAll Closes every folder.
 * @param onGroupMenu Opens the grouping menu.
 * @param onShelve Shelves the checked files; absent hides the button.
 * @param shelveDisabled True when nothing can be shelved right now.
 * @param onRefresh Reloads the changes.
 * @param rollbackConfirm True while the rollback waits for a second click.
 * @param rollbackDisabled True when nothing can be rolled back.
 * @param onRollback Rolls back the checked files.
 * @param showIgnored Whether ignored files are listed.
 * @param onToggleIgnored Flips `showIgnored`; absent hides the button.
 */
export function CommitToolbar({
  groupBy,
  onExpandAll,
  onCollapseAll,
  onGroupMenu,
  onShelve,
  shelveDisabled,
  onRefresh,
  rollbackConfirm,
  rollbackDisabled,
  onRollback,
  showIgnored,
  onToggleIgnored,
}: {
  groupBy: "directory" | "flat";
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onGroupMenu: (e: MouseEvent) => void;
  onShelve?: () => void;
  shelveDisabled: boolean;
  onRefresh: () => void;
  rollbackConfirm: boolean;
  rollbackDisabled: boolean;
  onRollback: () => void;
  showIgnored: boolean;
  onToggleIgnored?: () => void;
}) {
  const ignoredLabel = showIgnored ? "Hide ignored files" : "Show ignored files";
  return (
    <>
      <ToolButton label="Expand all" onClick={onExpandAll}>
        <UnfoldVertical className="size-3.5" />
      </ToolButton>
      <ToolButton label="Collapse all" onClick={onCollapseAll}>
        <FoldVertical className="size-3.5" />
      </ToolButton>
      <ToolButton
        label="Group by"
        title={`Group by: ${groupBy === "directory" ? "Directory" : "Flat"}`}
        onClick={onGroupMenu}
        className={cn(groupBy === "flat" && "text-foreground")}
      >
        <FolderTree className="size-3.5" />
      </ToolButton>
      {onShelve && (
        <ToolButton
          label="Shelve silently"
          title="Shelve checked files without asking"
          disabled={shelveDisabled}
          onClick={onShelve}
          className="disabled:opacity-40"
        >
          <Archive className="size-3.5" />
        </ToolButton>
      )}
      <ToolButton label="Refresh changes" onClick={onRefresh}>
        <RefreshCw className="size-3.5" />
      </ToolButton>
      <ToolButton
        label={rollbackConfirm ? "Confirm rollback checked files" : "Rollback checked files"}
        title={rollbackConfirm ? "Click again to rollback checked files" : "Rollback checked files"}
        disabled={rollbackDisabled}
        onClick={onRollback}
        className={cn(
          "disabled:opacity-40",
          rollbackConfirm && "text-destructive hover:text-destructive",
        )}
      >
        <Undo2 className="size-3.5" />
      </ToolButton>
      {onToggleIgnored && (
        <ToolButton
          label={ignoredLabel}
          pressed={showIgnored}
          onClick={onToggleIgnored}
          className={cn(showIgnored && "text-foreground")}
        >
          {showIgnored ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        </ToolButton>
      )}
    </>
  );
}
