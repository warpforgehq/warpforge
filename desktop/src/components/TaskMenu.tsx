import { MoreHorizontal, MoreVertical } from "lucide-react";

import { useTaskMenuItems } from "@/components/taskMenuItems";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import type { TaskInfo } from "../protocol";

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
  const items = useTaskMenuItems(task, {
    onComplete: onClose,
    pinned,
    onToggleRailPin: onTogglePin,
  });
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
        <DropdownMenuContent side={side} align="end" className="w-48">
          <DropdownMenuItem onSelect={items.regenerate.onSelect}>
            {items.regenerate.icon}
            {items.regenerate.label}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={items.railPin.onSelect}>
            {items.railPin.icon}
            {items.railPin.label}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={items.archive.disabled} onSelect={items.archive.onSelect}>
            {items.archive.icon}
            {items.archive.label}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            disabled={items.delete.disabled}
            onSelect={items.delete.onSelect}
          >
            {items.delete.icon}
            {items.delete.label}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {items.dialogs}
    </>
  );
}
