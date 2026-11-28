import { useSyncExternalStore } from "react";

import { daemon, type DaemonState } from "@/daemon";

/** The selector must return a stable value while the selected fields are unchanged. */
export function useDaemonSelector<T>(select: (state: DaemonState) => T): T {
  return useSyncExternalStore(daemon.subscribe, () => select(daemon.getState()));
}
