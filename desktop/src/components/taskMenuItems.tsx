import { Archive, Pin, PinOff, Trash2, WandSparkles } from "lucide-react";
import type { ReactNode } from "react";

import { useTaskActions } from "@/components/TaskActionDialogs";
import { regenerateTaskTitle } from "@/lib/taskTitle";
import type { TaskInfo } from "@/protocol";

/** One action in a task menu, shared by the dropdown and the tab context menu. */
export interface TaskMenuItem {
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  destructive?: boolean;
  onSelect: () => void;
}

export interface TaskMenuItems {
  regenerate: TaskMenuItem;
  railPin: TaskMenuItem;
  archive: TaskMenuItem;
  delete: TaskMenuItem;
  dialogs: ReactNode;
}

/**
 * The task actions both the header menu and a tab's context menu offer.
 * @param task the task the menu belongs to
 * @param options.onComplete runs after an archive or delete settles
 * @param options.pinned whether the task is pinned to the rail
 * @param options.onToggleRailPin toggles the rail pin
 * @returns the shared items plus any confirmation dialogs they open
 */
export function useTaskMenuItems(
  task: TaskInfo,
  options: {
    onComplete?: () => void;
    pinned: boolean;
    onToggleRailPin: () => void;
  },
): TaskMenuItems {
  const actions = useTaskActions(task, options.onComplete);
  return {
    regenerate: {
      label: "Regenerate title",
      icon: <WandSparkles />,
      onSelect: () => void regenerateTaskTitle(task),
    },
    railPin: {
      label: options.pinned ? "Unpin from rail" : "Pin to rail",
      icon: options.pinned ? <PinOff /> : <Pin />,
      onSelect: options.onToggleRailPin,
    },
    archive: {
      label: "Archive task",
      icon: <Archive />,
      disabled: actions.busy,
      onSelect: actions.archiveTask,
    },
    delete: {
      label: "Delete task",
      icon: <Trash2 />,
      destructive: true,
      disabled: actions.busy,
      onSelect: actions.deleteTask,
    },
    dialogs: actions.dialogs,
  };
}
