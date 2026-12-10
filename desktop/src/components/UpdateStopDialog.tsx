import { useSyncExternalStore } from "react";

import { updater } from "@/lib/updater";

import { ConfirmDialog } from "./ConfirmDialog";

/** Asks before an update stops running work; opened from every install entry point. */
export function UpdateStopDialog() {
  const state = useSyncExternalStore(updater.subscribe, updater.getState);
  if (!state.blockers) return null;
  return (
    <ConfirmDialog
      open
      title="Stop everything and update?"
      description={`Updating restarts Warpforge and stops ${state.blockers.join(", ")}.`}
      confirmLabel="Stop everything and update"
      busyLabel="Stopping…"
      onCancel={() => updater.cancelInstall()}
      onConfirm={() => updater.confirmStopAndInstall()}
    />
  );
}
