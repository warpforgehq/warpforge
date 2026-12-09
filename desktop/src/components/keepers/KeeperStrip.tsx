import { Check } from "lucide-react";

import { runLabel, STRIP_LENGTH, stripTone, type StripTone } from "@/lib/keepers";
import { cn } from "@/lib/utils";
import type { KeeperRun } from "@/protocol";

const TONE: Record<StripTone, string> = {
  green: "bg-ok/80 text-white",
  grey: "bg-muted-foreground/25",
  red: "bg-destructive/85 text-white",
  running: "animate-pulse border border-ok/60 bg-transparent",
};

/**
 * The keeper's last ten runs, oldest on the left: green with a tick, red with
 * the count, grey for a run that settled nothing.
 * @param runs The keeper's runs, oldest first.
 * @param precision Appended to each cell's tooltip, e.g. `Precision 75% of 4 resolved`.
 * @returns The strip, or nothing when there are no runs.
 */
export function KeeperStrip({
  runs,
  precision,
}: {
  runs: readonly KeeperRun[];
  precision?: string;
}) {
  if (runs.length === 0) return null;
  return (
    <ol aria-label="Last runs" className="flex shrink-0 items-center gap-0.5">
      {runs.slice(-STRIP_LENGTH).map((run) => {
        const tone = stripTone(run);
        const label = runLabel(run);
        return (
          <li
            key={run.id}
            data-tone={tone}
            title={precision ? `${label}\n${precision}` : label}
            aria-label={label}
            className={cn(
              "tnum flex h-4 min-w-4 items-center justify-center rounded-sm px-0.5 text-[10px] leading-none font-medium",
              TONE[tone],
            )}
          >
            {tone === "red" ? run.count : null}
            {tone === "green" ? <Check aria-hidden className="size-2.5" strokeWidth={3} /> : null}
          </li>
        );
      })}
    </ol>
  );
}
