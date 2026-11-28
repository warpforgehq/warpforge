import { useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, useEffect, useSyncExternalStore } from "react";

import { LANGUAGE_SERVERS_QUERY_KEY } from "@/components/LanguageServersPanel";
import Sidebar from "@/components/Sidebar";
import { selectSidebarState } from "@/components/Sidebar/state";
import { daemon } from "@/daemon";
import {
  AGENT_UPDATE_POLL_MS,
  agentUpdatesQueryKey,
  useAgentUpdates,
} from "@/hooks/useAgentUpdates";
import { useDaemonSelector } from "@/hooks/useDaemonSelector";
import { useChannelsSync, usePeerFeedSync } from "@/hooks/usePeerFeed";
import { usePrAssistantLifecycle } from "@/hooks/usePrAssistantLifecycle";
import { useSmithsSync } from "@/hooks/useSmiths";
import { runOnIdle } from "@/lib/idle";
import { resolveSmithsProject } from "@/lib/smithsProject";
import type { Snapshot } from "@/protocol";
import { useUi } from "@/store/ui";
import { NewSmithDialog } from "@/views/team/smiths/NewSmithDialog";

export const getSnapshot = () => daemon.getState().snapshot;
export const getConnection = () => daemon.getState().connection;
export const getConnectionError = () => daemon.getState().connectionError;
export const getPendingAgentSetup = () => daemon.getState().pendingAgentSetup;

export function LiveSidebar(props: Omit<ComponentProps<typeof Sidebar>, "state">) {
  const state = useDaemonSelector(selectSidebarState);
  return <Sidebar state={state} {...props} />;
}

/**
 * Retires a PR Assistant conversation when its pull request is done with.
 *
 * A component rather than a hook call in `App`: it reads the inbox listing
 * through React Query, and `App` renders above the provider. Every project,
 * because a listing scoped to one says nothing about the others.
 */
export function PrAssistantLifecycleHost({ projects }: { projects: string[] }) {
  usePrAssistantLifecycle(projects);
  return null;
}

/**
 * Owns the agent-package version poll for the whole app, so an out-of-date
 * agent CLI reaches the sidebar dot without anyone opening Settings. A
 * component for the same reason as `PrAssistantLifecycleHost`.
 */
export function AgentUpdatesHost() {
  useAgentUpdates();
  return null;
}

/** Keeps the peer feed live app-wide, for the Team view, its badge and the
 *  needs-you rail's message-limit alerts. */
export function PeerFeedHost() {
  usePeerFeedSync();
  useChannelsSync();
  return null;
}

/** The New smith dialog, opened from anywhere through the UI store. */
export function NewSmithHost({ snapshot }: { snapshot: Snapshot }) {
  const open = useUi((state) => state.newSmithOpen);
  const close = useUi((state) => state.closeNewSmith);
  const picked = useUi((state) => state.smithsProject);
  const selectedProjectId = useUi((state) => state.selectedProjectId);
  if (!open) return null;
  const projects = snapshot.projects.map((p) => p.name);
  return (
    <NewSmithDialog
      snapshot={snapshot}
      project={resolveSmithsProject(picked, projects, selectedProjectId)}
      onClose={close}
    />
  );
}

/** Keeps the Smiths live app-wide, for Team, the feed and the board. */
export function SmithsHost() {
  useSmithsSync();
  return null;
}

/**
 * Warms the two Settings detections the user would otherwise watch paint a
 * skeleton. Both shell out and take seconds; on idle after the daemon connects,
 * the cache already holds the answer the page will read. Keys already in cache
 * are skipped, and the agent key is the same one `AgentUpdatesHost` polls.
 */
export function SettingsPrefetchHost() {
  const connection = useSyncExternalStore(daemon.subscribe, getConnection);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (connection !== "connected") return;
    return runOnIdle(() => {
      if (queryClient.getQueryData(LANGUAGE_SERVERS_QUERY_KEY) === undefined) {
        void queryClient.prefetchQuery({
          queryKey: LANGUAGE_SERVERS_QUERY_KEY,
          queryFn: () => daemon.detectLanguageServers(),
          staleTime: 5 * 60_000,
        });
      }
      if (queryClient.getQueryData(agentUpdatesQueryKey) === undefined) {
        void queryClient.prefetchQuery({
          queryKey: agentUpdatesQueryKey,
          queryFn: () => daemon.detectAgents(),
          staleTime: AGENT_UPDATE_POLL_MS - 5_000,
        });
      }
    });
  }, [connection, queryClient]);
  return null;
}
