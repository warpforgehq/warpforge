import { Loader2, Sparkles } from "lucide-react";

import { cn } from "@/lib/utils";
import { useUi } from "@/store/ui";

const SETUP_HINT = "Pick an agent for git text in Settings → Tasks";

/** Opens Settings → Tasks with the "Agent for git text" row highlighted. */
export function openTextGenSettings() {
  const ui = useUi.getState();
  ui.openSettings();
  ui.setSettingsPage("tasks", "text-gen-agent");
}

/**
 * The sparkle button that drafts git text. Without a configured agent it
 * stays clickable and leads to the setting instead of going dead.
 * @param label Accessible name of the drafting action.
 * @param hint Tooltip shown when an agent is configured.
 * @param busy True while a draft is being generated.
 * @param disabled Blocks drafting for reasons other than a missing agent.
 * @param className Positioning classes from the host field.
 * @param onDraft Starts drafting.
 * @param onSetup Runs before Settings opens, e.g. to close a dialog.
 */
export function DraftButton({
  label,
  hint,
  busy,
  disabled = false,
  className,
  onDraft,
  onSetup,
}: {
  label: string;
  hint: string;
  busy: boolean;
  disabled?: boolean;
  className: string;
  onDraft: () => void;
  onSetup?: () => void;
}) {
  const ready = useUi((s) => !!s.textGenAgentId);
  return (
    <button
      type="button"
      className={cn(
        "rounded p-1 transition-colors hover:bg-secondary disabled:pointer-events-none disabled:opacity-40",
        ready
          ? "text-violet-400 hover:text-violet-300"
          : "text-muted-foreground hover:text-foreground",
        className,
      )}
      disabled={busy || (ready && disabled)}
      aria-label={ready ? label : SETUP_HINT}
      title={ready ? hint : SETUP_HINT}
      onClick={() => {
        if (ready) {
          onDraft();
          return;
        }
        onSetup?.();
        openTextGenSettings();
      }}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
    </button>
  );
}
