import { AlertTriangle, Check, ChevronDown, FileDown, Route } from "lucide-react";
import { useRef } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import type { WorkflowMeta } from "../protocol";

/**
 * How a task executes. `agent` works itself and delegates or starts a
 * workflow only when that helps; `factory` runs a fixed pipeline (a workflow
 * template) from the start and can open a draft PR when it succeeds.
 */
export type TaskMode = "agent" | "factory";

/** Standalone focus shape: a bare control gets a 2px ring with a 1px offset. */
const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";
const ACTIVE_CONTROL = "border-primary/40 bg-primary/10 text-foreground";

/**
 * Workflow template picker, shown only in `factory` mode. Invalid templates
 * stay listed (with their parse error) so a typo in a project's YAML is visible
 * here rather than silently missing.
 */
export function WorkflowPicker({
  workflows,
  selected,
  onSelect,
  onEject,
}: {
  workflows: WorkflowMeta[];
  selected: WorkflowMeta | null;
  onSelect: (id: string | null) => void;
  onEject: (id: string) => void;
}) {
  // Radix closes the menu on pointer-up, so a nested <button> unmounts before
  // its click ever fires — the eject affordance has to be part of the menu
  // item and tell `onSelect` which of the two actions was aimed at. Keyboard
  // selection never sets this, so Enter always means "pick this pipeline".
  const ejecting = useRef(false);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="Which pipeline to run"
          className={cn(
            "flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[13px] transition-colors",
            FOCUS_RING,
            selected ? ACTIVE_CONTROL : "border-border text-muted-foreground",
          )}
        >
          <Route className="size-3.5 shrink-0" />
          <span className="max-w-40 truncate" title={selected?.name}>
            {selected ? selected.name : "Pick a pipeline"}
          </span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
          Pipelines
        </DropdownMenuLabel>
        {workflows.map((w) => (
          <DropdownMenuItem
            key={w.id}
            disabled={!w.valid}
            title={w.valid ? (w.warnings ?? []).join("\n") || undefined : (w.error ?? undefined)}
            onPointerDownCapture={(event) => {
              ejecting.current = !!(event.target as HTMLElement).closest("[data-eject]");
            }}
            onSelect={(event) => {
              if (!ejecting.current) {
                onSelect(w.id);
                return;
              }
              ejecting.current = false;
              // Stay open: the row redraws as a project workflow once the copy
              // lands, which is the confirmation that it worked.
              event.preventDefault();
              onEject(w.id);
            }}
          >
            <span className="flex w-full items-start gap-2">
              <Check
                className={cn(
                  "mt-0.5 size-3.5 shrink-0",
                  selected?.id === w.id ? "opacity-100" : "opacity-0",
                )}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-[13px]">{w.name}</span>
                  {w.source === "builtin" && (
                    <span className="shrink-0 rounded bg-secondary px-1 text-[11px] text-muted-foreground">
                      built-in
                    </span>
                  )}
                  {!w.valid && <AlertTriangle className="size-3 shrink-0 text-destructive" />}
                </span>
                <span className="truncate text-[11px] text-muted-foreground">
                  {w.valid ? (w.stages ?? []).join(" → ") : (w.error ?? "invalid workflow")}
                </span>
              </span>
              {w.source === "builtin" && w.valid && (
                <span
                  data-eject
                  role="button"
                  title="Save an editable copy in .warpforge/workflows/"
                  aria-label={`Save ${w.name} into this project`}
                  className="ml-auto flex shrink-0 items-center self-center rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <FileDown className="size-3.5" />
                </span>
              )}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
