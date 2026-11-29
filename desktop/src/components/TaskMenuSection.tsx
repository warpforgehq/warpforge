import { useQuery } from "@tanstack/react-query";
import {
  Archive,
  FolderOpen,
  GitBranch,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  WandSparkles,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import { FactoryMenuItems } from "@/components/Sidebar/FactoryMenuItems";
import type { useTaskActions } from "@/components/TaskActionDialogs";
import { copyText } from "@/lib/clipboard";
import { isDesktopShell } from "@/lib/dictation";
import { isFactoryTask } from "@/lib/factory";
import { regenerateTaskTitle } from "@/lib/taskTitle";
import type { GitBranchList, TaskInfo } from "@/protocol";
import { daemonQuery } from "@/query";
import { useUi } from "@/store/ui";

/** The menu parts a dropdown or context menu supplies to the shared section. */
export interface TaskMenuPrimitives {
  Item: ComponentType<{
    children?: ReactNode;
    className?: string;
    disabled?: boolean;
    inset?: boolean;
    onSelect?: () => void;
  }>;
  Separator: ComponentType;
}

export type TaskActions = ReturnType<typeof useTaskActions>;

/**
 * The task actions both the header menu and a tab's context menu offer, in one
 * order with one set of icons.
 * @param task the task the actions belong to
 * @param actions the dialogs and busy state owned by the calling menu
 * @param pinned whether the task is pinned to the rail
 * @param onToggleRailPin toggles the rail pin
 * @param onRename starts renaming the task's tab
 * @param showReveal whether to offer Reveal in sidebar
 * @param onArchiveMerged archives the task and removes its merged worktree, when offered
 * @param primitives the menu's own item and separator components
 */
export function TaskMenuSection({
  task,
  actions,
  pinned,
  onToggleRailPin,
  onRename,
  showReveal = true,
  onArchiveMerged,
  primitives,
}: {
  task: TaskInfo;
  actions: TaskActions;
  pinned: boolean;
  onToggleRailPin: () => void;
  onRename: () => void;
  showReveal?: boolean;
  onArchiveMerged?: () => void;
  primitives: TaskMenuPrimitives;
}) {
  const { Item, Separator } = primitives;
  const branch = useQuery({
    enabled: isDesktopShell() && !!task.project,
    queryFn: daemonQuery<GitBranchList>("git.branches", { task_id: task.id }),
    queryKey: ["branches", task.id],
  }).data?.current;

  const revealWorktree = async () => {
    if (!task.worktree || !isDesktopShell()) return;
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(task.worktree);
  };

  return (
    <>
      {isFactoryTask(task) && <FactoryMenuItems task={task} primitives={primitives} />}
      <Item onSelect={onToggleRailPin}>
        {pinned ? <PinOff /> : <Pin />}
        {pinned ? "Unpin from rail" : "Pin to rail"}
      </Item>
      <Separator />
      <Item onSelect={onRename}>
        <Pencil />
        Rename
      </Item>
      <Item onSelect={() => void regenerateTaskTitle(task)}>
        <WandSparkles />
        Regenerate title
      </Item>
      {showReveal && (
        <Item onSelect={() => useUi.getState().revealTask(task.id)}>
          <PanelLeft />
          Reveal in sidebar
        </Item>
      )}
      {branch && (
        <Item onSelect={() => void copyText(branch, "branch name")}>
          <GitBranch />
          Copy branch name
        </Item>
      )}
      {task.worktree && (
        <Item onSelect={() => void revealWorktree()}>
          <FolderOpen />
          Open worktree in Finder
        </Item>
      )}
      <Separator />
      <Item disabled={actions.busy} onSelect={actions.archiveTask}>
        <Archive />
        Archive
      </Item>
      {onArchiveMerged && (
        <Item onSelect={onArchiveMerged}>
          <Archive />
          Archive and remove worktree
        </Item>
      )}
      <Item
        className="text-destructive focus:text-destructive"
        disabled={actions.busy}
        onSelect={actions.deleteTask}
      >
        <Trash2 />
        Delete
      </Item>
    </>
  );
}
