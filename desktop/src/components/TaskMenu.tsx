import { MoreHorizontal, MoreVertical } from "lucide-react";
import { useRef } from "react";

import { useTaskActions } from "@/components/TaskActionDialogs";
import { TaskMenuSection, type TaskMenuPrimitives } from "@/components/TaskMenuSection";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTabs } from "@/store/tabs";

import type { TaskInfo } from "../protocol";

const primitives: TaskMenuPrimitives = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
};

export function TaskMenu({
  onClose,
  onTogglePin,
  pinned,
  task,
  side,
}: {
  onClose: () => void;
  onTogglePin: () => void;
  pinned: boolean;
  task: TaskInfo;
  /** Where the menu opens; below its trigger by default. */
  side?: "left" | "bottom";
}) {
  const actions = useTaskActions(task, onClose);
  const ensure = useTabs((state) => state.ensure);
  const requestRename = useTabs((state) => state.requestRename);
  const renameRequested = useRef(false);

  const rename = () => {
    renameRequested.current = true;
    ensure(task.id);
    requestRename(task.id);
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className={
              side === "left" ? "size-7 text-muted-foreground hover:text-foreground" : "size-7"
            }
            aria-label="Task actions"
          >
            {side === "left" ? (
              <MoreVertical className="size-4" />
            ) : (
              <MoreHorizontal className="size-4" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={side}
          align="end"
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
            pinned={pinned}
            onToggleRailPin={onTogglePin}
            onRename={rename}
            primitives={primitives}
          />
        </DropdownMenuContent>
      </DropdownMenu>

      {actions.dialogs}
    </>
  );
}
