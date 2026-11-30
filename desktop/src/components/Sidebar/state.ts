import { shallow } from "zustand/shallow";

import type { SessionUpdate } from "@/protocol";
import type { Pin } from "@/store/pins";

import type { DaemonState } from "../../daemon";

export type SidebarRailState = Pick<DaemonState, "connection" | "snapshot" | "snapshotReady">;
export type SidebarTreeState = Pick<
  DaemonState,
  "sessionUpdates" | "snapshot" | "taskKeepers" | "taskPullRequests"
>;
export type SidebarState = SidebarRailState & SidebarTreeState;

// Keep shared project pins available for sync even when their button is hidden locally.
export function isProjectPinAvailable(pin: Pin, state: SidebarRailState): boolean {
  return (
    pin.kind !== "project" ||
    !state.snapshotReady ||
    state.snapshot.projects.some((project) => project.name === pin.id)
  );
}

const permissionRows = new WeakMap<SessionUpdate[], SessionUpdate[]>();
let lastTranscripts: DaemonState["sessionUpdates"] | undefined;
let lastSidebar: SidebarState | undefined;

function selectPermissionRows(
  transcripts: DaemonState["sessionUpdates"],
  previous: DaemonState["sessionUpdates"],
) {
  const selected: DaemonState["sessionUpdates"] = {};
  for (const [taskId, updates] of Object.entries(transcripts)) {
    let rows = permissionRows.get(updates);
    if (!rows) {
      rows = updates.filter(
        (update) => update.kind === "permission_request" || update.kind === "permission_resolved",
      );
      if (previous[taskId] && shallow(rows, previous[taskId])) rows = previous[taskId];
      permissionRows.set(updates, rows);
    }
    if (rows.length > 0) selected[taskId] = rows;
  }
  return shallow(previous, selected) ? previous : selected;
}

export function selectSidebarState(state: DaemonState): SidebarState {
  const sessionUpdates =
    lastSidebar && lastTranscripts === state.sessionUpdates
      ? lastSidebar.sessionUpdates
      : selectPermissionRows(state.sessionUpdates, lastSidebar?.sessionUpdates ?? {});
  lastTranscripts = state.sessionUpdates;
  const selected: SidebarState = {
    connection: state.connection,
    sessionUpdates,
    snapshot: state.snapshot,
    snapshotReady: state.snapshotReady,
    taskKeepers: state.taskKeepers,
    taskPullRequests: state.taskPullRequests,
  };
  if (!lastSidebar || !shallow(lastSidebar, selected)) lastSidebar = selected;
  return lastSidebar;
}
