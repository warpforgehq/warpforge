import { Plus } from "lucide-react";
import { Fragment } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type KeeperPresetId, missingPresets } from "@/lib/keepers";
import type { KeeperEntry, KeeperPreset } from "@/protocol";

const GROUPS = [
  { label: "On every commit", when: "commit" },
  { label: "Before the pull request", when: "ready" },
] as const;

/**
 * **Add keeper**: a new keeper with its own prompt, and the built-ins the
 * project has no file for, grouped by when they run.
 * @param entries The project's keeper files.
 * @param presets The built-ins the daemon offers.
 * @param onAdd Writes the picked preset.
 * @param onNew Opens the editor on a new keeper.
 * @returns The menu.
 */
export function AddKeeper({
  entries,
  presets: offered,
  onAdd,
  onNew,
}: {
  entries: readonly KeeperEntry[];
  presets: readonly KeeperPreset[];
  onAdd: (preset: KeeperPresetId) => void;
  onNew: () => void;
}) {
  const presets = missingPresets(entries, offered);
  const groups = GROUPS.map((group) => ({
    ...group,
    presets: presets.filter((preset) => preset.when === group.when),
  })).filter((group) => group.presets.length > 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">
          <Plus aria-hidden />
          Add keeper
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 text-left">
        <DropdownMenuItem className="items-start py-1.5" onSelect={onNew}>
          <span className="flex flex-col gap-0.5">
            <span className="text-[13px] font-medium">New keeper</span>
            <span className="text-xs text-muted-foreground">Write your own prompt</span>
          </span>
        </DropdownMenuItem>
        {groups.map((group) => (
          <Fragment key={group.when}>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="font-medium text-muted-foreground">
              {group.label}
            </DropdownMenuLabel>
            {group.presets.map((preset) => (
              <DropdownMenuItem
                key={preset.id}
                className="items-start py-1.5"
                onSelect={() => onAdd(preset.id)}
              >
                <span className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-medium">{preset.name}</span>
                  <span className="text-xs text-muted-foreground">{preset.description}</span>
                </span>
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
