import { shallow } from "zustand/shallow";

import type { DaemonState } from "../../daemon";
import type { SessionUpdate } from "@/protocol";

export type SidebarRailState = Pick<DaemonState, "connection" | "snapshot" | "snapshotReady">;
export type SidebarTreeState = Pick<
  DaemonState,
  "sessionUpdates" | "snapshot" | "taskKeepers" | "taskPullRequests"
>;
export type SidebarState = SidebarRailState & SidebarTreeState;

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
