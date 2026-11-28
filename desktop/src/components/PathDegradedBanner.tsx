import { TriangleAlert } from "lucide-react";

export function PathDegradedBanner({ reason }: { reason?: string | null }) {
  if (!reason) return null;

  return (
    <div
      role="status"
      className="mx-2 mb-1 flex shrink-0 items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs"
      title={reason}
    >
      <TriangleAlert
        aria-hidden="true"
        className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
      />
      <span className="shrink-0 font-medium">PATH degraded</span>
      <span className="truncate text-muted-foreground">{reason}</span>
    </div>
  );
}
