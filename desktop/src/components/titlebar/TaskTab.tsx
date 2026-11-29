import { useQuery } from "@tanstack/react-query";
import { FolderOpen, GitBranch, PanelLeft, Pencil, Pin, PinOff, X } from "lucide-react";
import { useRef, useState, type DragEvent, type MouseEvent } from "react";
import { toast } from "sonner";

import { SIDEBAR_STATE_META, type SidebarTaskState } from "@/components/Sidebar/logic";
import { useTaskMenuItems } from "@/components/taskMenuItems";
import { TaskAgentMark } from "@/components/TaskSmith";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { daemon } from "@/daemon";
import { copyText } from "@/lib/clipboard";
import { isDesktopShell } from "@/lib/dictation";
import { taskLabel } from "@/lib/taskLabel";
import { MAX_TITLE_LENGTH } from "@/lib/taskTitle";
import { cn } from "@/lib/utils";
import type { GitBranchList, TaskInfo } from "@/protocol";
import { daemonQuery } from "@/query";
import { usePins } from "@/store/pins";
import { useUi } from "@/store/ui";

export const TAB_DRAG_MIME = "application/x-warpforge-tab";

/** The bulk close actions a tab's context menu offers. */
export interface TabMenuActions {
  canCloseOthers: boolean;
  canCloseLeft: boolean;
  canCloseRight: boolean;
  canCloseAll: boolean;
  canCloseFinished: boolean;
  onCloseOthers: () => void;
  onCloseLeft: () => void;
  onCloseRight: () => void;
  onCloseAll: () => void;
  onCloseFinished: () => void;
}

/**
 * One open task in the title bar: agent mark, title, status light, close.
 * @param task the task the tab shows
 * @param state its sidebar state, for the light
 * @param active whether it is the task on screen
 * @param pinned whether the tab sits in the pinned, compact strip
 * @param onSelect show the task
 * @param onClose close the tab; the task stays on the board
 * @param onTogglePinned pin or unpin the tab
 * @param onDropTab another tab was dropped onto this one
 * @param menu the bulk close actions and whether each does anything
 */
export function TaskTab({
  task,
  state,
  active,
  pinned,
  onSelect,
  onClose,
  onTogglePinned,
  onDropTab,
  menu,
}: {
  task: TaskInfo;
  state: SidebarTaskState;
  active: boolean;
  pinned: boolean;
  onSelect: () => void;
  onClose: () => void;
  onTogglePinned: () => void;
  onDropTab: (draggedId: string) => void;
  menu: TabMenuActions;
}) {
  const label = taskLabel(task);
  const meta = SIDEBAR_STATE_META[state];
  const quiet = state === "idle" || state === "settled" || state === "snoozed";
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const renameRequested = useRef(false);
  const branch = useQuery({
    enabled: menuOpen && isDesktopShell() && !!task.project,
    queryFn: daemonQuery<GitBranchList>("git.branches", { task_id: task.id }),
    queryKey: ["branches", task.id],
  }).data?.current;
  const railPinned = usePins((s) => s.has({ kind: "task", id: task.id }));
  const toggleRailPin = usePins((s) => s.toggle);
  const items = useTaskMenuItems(task, {
    onComplete: onClose,
    pinned: railPinned,
    onToggleRailPin: () => toggleRailPin({ kind: "task", id: task.id }),
  });

  const rename = async (title: string) => {
    try {
      await daemon.setTaskTitle(task.id, title);
    } catch (error) {
      toast.error("Could not rename the task", {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const revealWorktree = async () => {
    if (!task.worktree || !("__TAURI_INTERNALS__" in window)) return;
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(task.worktree);
  };

  const onAuxClick = (event: MouseEvent) => {
    if (event.button !== 1) return;
    event.preventDefault();
    onClose();
  };

  const compact = pinned && !editing;

  return (
    <>
      <ContextMenu onOpenChange={setMenuOpen}>
        <ContextMenuTrigger asChild>
          <div
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            title={`${label}\n${task.project || "Chat"} · ${meta.label}\nDouble-click to rename · Right-click for actions`}
            data-task-tab={task.id}
            data-active={active || undefined}
            data-pinned={pinned || undefined}
            draggable={!editing}
            onDragStart={(event: DragEvent) => {
              event.dataTransfer.setData(TAB_DRAG_MIME, task.id);
              event.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(event: DragEvent) => {
              if (event.dataTransfer.types.includes(TAB_DRAG_MIME)) event.preventDefault();
            }}
            onDrop={(event: DragEvent) => {
              const dragged = event.dataTransfer.getData(TAB_DRAG_MIME);
              if (dragged && dragged !== task.id) onDropTab(dragged);
            }}
            onClick={() => {
              if (!active) onSelect();
            }}
            onDoubleClick={() => setEditing(true)}
            onAuxClick={onAuxClick}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect();
              }
            }}
            className={cn(
              "group relative flex h-7 shrink-0 cursor-default select-none items-center rounded-md border text-[0.75rem] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              compact ? "w-9 justify-center gap-0 px-1" : "w-44 gap-1.5 pl-2.5 pr-1.5",
              active
                ? "border-transparent bg-foreground/[0.09] font-medium text-foreground"
                : "border-transparent text-muted-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground",
            )}
          >
            <TaskAgentMark task={task} className="size-3.5 shrink-0" />
            {editing ? (
              <input
                ref={(input) => {
                  input?.focus();
                  input?.select();
                }}
                aria-label="Task title"
                defaultValue={label}
                maxLength={MAX_TITLE_LENGTH}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter") event.currentTarget.blur();
                  else if (event.key === "Escape") {
                    event.currentTarget.value = label;
                    event.currentTarget.blur();
                  }
                }}
                onBlur={(event) => {
                  setEditing(false);
                  const next = event.currentTarget.value.trim();
                  if (next && next !== label) void rename(next);
                }}
                className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[0.75rem] text-foreground outline-none"
              />
            ) : (
              !pinned && <span className="min-w-0 flex-1 truncate">{label}</span>
            )}
            {(pinned || !quiet) && (
              <span
                aria-hidden
                data-status-light={state}
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  !active && !pinned && "group-hover:hidden",
                  meta.toneClass.replace(/^text-/, "bg-"),
                  meta.live && "motion-safe:animate-pulse",
                )}
              />
            )}
            {!pinned && (
              <button
                type="button"
                aria-label={`Close tab ${label}`}
                tabIndex={-1}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose();
                }}
                className={cn(
                  "size-4 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground",
                  active ? "grid" : "hidden group-hover:grid",
                )}
              >
                <X aria-hidden className="size-3" />
              </button>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuPortal>
          <ContextMenuContent
            className="w-56"
            onCloseAutoFocus={(event) => {
              if (renameRequested.current) {
                event.preventDefault();
                renameRequested.current = false;
                setEditing(true);
              }
            }}
          >
            <ContextMenuItem onSelect={onClose}>
              Close
              <ContextMenuShortcut>⌘W</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem disabled={!menu.canCloseOthers} onSelect={menu.onCloseOthers}>
              Close other tabs
            </ContextMenuItem>
            <ContextMenuItem disabled={!menu.canCloseLeft} onSelect={menu.onCloseLeft}>
              Close tabs to the left
            </ContextMenuItem>
            <ContextMenuItem disabled={!menu.canCloseRight} onSelect={menu.onCloseRight}>
              Close tabs to the right
            </ContextMenuItem>
            <ContextMenuItem disabled={!menu.canCloseAll} onSelect={menu.onCloseAll}>
              Close all
            </ContextMenuItem>
            <ContextMenuItem disabled={!menu.canCloseFinished} onSelect={menu.onCloseFinished}>
              Close finished
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onTogglePinned}>
              {pinned ? <PinOff /> : <Pin />}
              {pinned ? "Unpin tab" : "Pin tab"}
            </ContextMenuItem>
            <ContextMenuItem onSelect={items.railPin.onSelect}>
              {items.railPin.icon}
              {items.railPin.label}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={() => {
                renameRequested.current = true;
                setEditing(true);
              }}
            >
              <Pencil />
              Rename
            </ContextMenuItem>
            <ContextMenuItem onSelect={items.regenerate.onSelect}>
              {items.regenerate.icon}
              {items.regenerate.label}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => useUi.getState().revealTask(task.id)}>
              <PanelLeft />
              Reveal in sidebar
            </ContextMenuItem>
            {branch && (
              <ContextMenuItem onSelect={() => void copyText(branch, "branch name")}>
                <GitBranch />
                Copy branch name
              </ContextMenuItem>
            )}
            {task.worktree && (
              <ContextMenuItem onSelect={() => void revealWorktree()}>
                <FolderOpen />
                Open worktree in Finder
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem disabled={items.archive.disabled} onSelect={items.archive.onSelect}>
              {items.archive.icon}
              Archive
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenuPortal>
      </ContextMenu>
      {items.dialogs}
    </>
  );
}
