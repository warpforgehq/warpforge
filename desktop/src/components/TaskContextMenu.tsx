import { useRef, type ReactElement } from "react";

import { useTaskActions } from "@/components/TaskActionDialogs";
import { TaskMenuSection, type TaskMenuPrimitives } from "@/components/TaskMenuSection";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { TaskInfo } from "@/protocol";
import { usePins } from "@/store/pins";
import { useTabs } from "@/store/tabs";

const primitives: TaskMenuPrimitives = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
};

/**
 * A right-click menu on a task outside the title bar, rendering the same task
 * actions as a tab's menu.
 * @param task the task the menu belongs to
 * @param hideReveal whether "Reveal in sidebar" would point at the row itself
 * @param children the trigger
 */
export function TaskContextMenu({
  task,
  hideReveal,
  children,
}: {
  task: TaskInfo;
  hideReveal?: boolean;
  children: ReactElement;
}) {
  const actions = useTaskActions(task);
  const ensure = useTabs((state) => state.ensure);
  const requestRename = useTabs((state) => state.requestRename);
  const railPinned = usePins((state) => state.has({ kind: "task", id: task.id }));
  const toggleRailPin = usePins((state) => state.toggle);
  const renameRequested = useRef(false);

  const rename = () => {
    renameRequested.current = true;
    ensure(task.id);
    requestRename(task.id);
  };

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuPortal>
          <ContextMenuContent
            className="w-56"
            onCloseAutoFocus={(event) => {
              if (!renameRequested.current) return;
              event.preventDefault();
              renameRequested.current = false;
              ensure(task.id);
              requestRename(task.id);
            }}
          >
            <TaskMenuSection
              task={task}
              actions={actions}
              pinned={railPinned}
              onToggleRailPin={() => toggleRailPin({ kind: "task", id: task.id })}
              onRename={rename}
              showReveal={!hideReveal}
              primitives={primitives}
            />
          </ContextMenuContent>
        </ContextMenuPortal>
      </ContextMenu>
      {actions.dialogs}
    </>
  );
}
