import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import AppHeader from "@app/components/AppHeader";
import Sidebar from "@app/components/Sidebar";
import { RAIL_WIDTH } from "@app/components/Sidebar/Rail";
import { SplitLine } from "@app/components/titlebar/SplitLine";
import { TooltipProvider } from "@app/components/ui/tooltip";
import { daemon } from "@app/daemon";
import { useChannelsSync, usePeerFeedSync } from "@app/hooks/usePeerFeed";
import { runnerStatusKey } from "@app/hooks/useRunner";
import { useSmithsSync } from "@app/hooks/useSmiths";
import { DEFAULT_INBOX_FILTERS } from "@app/lib/inboxFilters";
import { usePeersStore } from "@app/store/peers";
import { usePrFeedbackStore } from "@app/store/prFeedback";
import { useSmithsStore } from "@app/store/smiths";
import { PANEL_BOUNDS, usePanelLayout } from "@app/store/panelLayout";
import { useTabs } from "@app/store/tabs";
import { DEFAULT_TASK_SURFACE, type SidebarMode, useUi } from "@app/store/ui";
import InboxView from "@app/views/InboxView";
import TaskDetail from "@app/views/TaskDetail";
import Team from "@app/views/Team";

import { containFrame } from "./containFrame";
import { playScene, type Playback } from "./playback";
import { pressWithPointer } from "./pointer";
import { sceneById, type Scene } from "./scenes";

/**
 * The task panel's width here: room for a nested task's title beside its
 * stage chip, which is the longest row the scenes draw.
 */
const DEMO_PANEL_WIDTH = 330;

/**
 * Open each listed task's subtasks once they exist. Once only, so a visitor
 * can fold them again.
 * @param taskIds The tasks to open.
 * @returns Stops waiting for the ones that have not appeared.
 */
function expandTasks(taskIds: readonly string[]): () => void {
  const pending = new Set(taskIds);
  const id = setInterval(() => {
    for (const taskId of pending) {
      const twisty = document.querySelector<HTMLButtonElement>(`button[data-expand="${taskId}"]`);
      if (!twisty) continue;
      if (twisty.getAttribute("aria-label")?.startsWith("Expand")) twisty.click();
      pending.delete(taskId);
    }
    if (pending.size === 0) clearInterval(id);
  }, 200);
  return () => clearInterval(id);
}

/**
 * The demo's own query client, rather than the app's exported one.
 *
 * Components read the client off React context, so nothing here needs the
 * app's instance — and borrowing it would drag a nominal type across the two
 * package trees, which ends with the checker and the bundler disagreeing about
 * how many query clients exist. Nothing is fetched over a network here, so
 * there is nothing to retry and nothing to go stale.
 */
const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false, staleTime: 0 } },
});

/** What a scene's script changes, so a replay has to fetch it again. */
const REPLAYED_QUERIES = new Set(["runner", "pull", "diff", "fileContents", "fileList"]);

/**
 * Put the world back to where `scene` starts.
 *
 * Demo mode's reseed covers the snapshot and the transcripts. Pull requests,
 * cached queries, the PR-feedback marks, the Smiths and the peer feed live
 * outside it, so they are reset here. A replay resets navigation only, so
 * the tab a visitor picked survives it.
 */
function startScene(scene: Scene, replay = false) {
  for (const taskId of Object.keys(daemon.getState().taskPullRequests ?? {})) {
    daemon.demoEvent({ data: { pull_request: null, task_id: taskId }, event: "task.pullRequest" });
  }
  usePrFeedbackStore.setState({ handledByTask: {} });
  const seed = scene.seed();
  daemon.enableDemoMode(seed);
  // The sync hooks load these once per connect, which a reseed is not.
  useSmithsStore.getState().load(seed.smiths ?? []);
  usePeersStore.getState().load(seed.peerMessages ?? [], { mutedTasks: [], pausedProjects: [] });
  usePeersStore.getState().setChannels(seed.channels ?? []);
  void queryClient.resetQueries(
    replay ? { predicate: ({ queryKey }) => REPLAYED_QUERIES.has(String(queryKey[0])) } : undefined,
  );
  const nav = {
    inboxSelectedKey: null,
    openTaskId: scene.openTaskId,
    sidebarMode: "tasks",
    teamSelection: null,
    view: "start",
    ...scene.nav,
  } as const;
  if (replay) {
    useUi.setState(nav);
    return;
  }
  // The tab strip persists on the landing page's origin; each scene starts bare.
  useTabs.setState({ closed: [], open: [] });
  usePanelLayout.setState({ chatOnRight: false, panelSizes: { diff: PANEL_BOUNDS.diff.min } });
  // The app's own defaults, minus the ones that only make sense at desk
  // width: side-by-side diff, and the wide task panel and changes rail.
  useUi.setState({
    ...nav,
    diffPanelCollapsed: false,
    diffView: "unified",
    inboxFilters: DEFAULT_INBOX_FILTERS,
    // The editor offers to install a language server when it cannot attach
    // one, which it never can here. The app's own off switch avoids the nag.
    lspEnabled: false,
    openTaskNav: null,
    panelScope: null,
    settingsOpen: false,
    sidebarWidth: DEMO_PANEL_WIDTH,
    ...scene.ui,
  });
}

/**
 * Answer the scene's own RPCs ahead of demo mode.
 *
 * `task.pullRequests` replaces the client's whole pull-request map with its
 * reply, and demo mode answers `{}`, so it echoes the map the scene's events
 * built — otherwise opening a task would wipe its PR chip. The Smiths and
 * peer-feed loads echo their stores for the same reason.
 */
function serveScene(scene: () => Scene) {
  const inner = daemon.request.bind(daemon);
  daemon.request = (method: string, params?: unknown) => {
    const answered = scene().request?.(method, params);
    if (answered) return answered;
    const peers = usePeersStore.getState();
    switch (method) {
      case "task.pullRequests":
        return Promise.resolve({ pullRequests: daemon.getState().taskPullRequests ?? {} });
      case "smiths.list":
        return Promise.resolve({ smiths: Object.values(useSmithsStore.getState().smiths) });
      case "peers.feed":
        return Promise.resolve({ messages: Object.values(peers.records) });
      case "peers.alerts":
        return Promise.resolve({ messages: [] });
      case "peers.controls":
        return Promise.resolve(peers.controls);
      case "channels.list":
        return Promise.resolve({ channels: Object.values(peers.channels) });
      default:
        return inner(method, params);
    }
  };
}

/** The landing page picks a scene through the frame's URL fragment. */
const sceneInHash = () => sceneById(window.location.hash.slice(1));

/**
 * The landing page's demo: the desktop app, running on the page.
 *
 * Not a mock-up of the app — the app. `Sidebar`, `AppHeader`, `TaskDetail`
 * and `InboxView` are imported straight out of `desktop/src`, and the only
 * thing swapped is what they read from: `daemon.enableDemoMode` seeds the
 * store and serves the reads, and each scene replays a run through the real
 * reducer.
 *
 * The upside is that this can never drift into a flattering lie — if a pill or
 * a diff row looks a certain way here, that is how the product looks. The cost
 * is that a refactor in `desktop/src` can break this build, which is the
 * trade we want: the website noticing is better than the website lying.
 */
export default function AppDemo() {
  const { snapshot: live } = useSyncExternalStore(daemon.subscribe, daemon.getState);
  const [scene, setScene] = useState(sceneInHash);
  const openTaskId = useUi((s) => s.openTaskId);
  const view = useUi((s) => s.view);
  const sidebarMode = useUi((s) => s.sidebarMode);
  const sidebarWidth = useUi((s) => s.sidebarWidth);

  const current = useRef(scene);
  current.current = scene;

  // Seed before first paint so the shell never flashes an empty state.
  const seeded = useRef(false);
  if (!seeded.current) {
    seeded.current = true;
    containFrame();
    serveScene(() => current.current);
    startScene(scene);
  }

  // `SmithsHost` and `PeerFeedHost`, as the app mounts them.
  useSmithsSync();
  usePeerFeedSync();
  useChannelsSync();

  // `useRunnerEvents`, against the demo's own client: the hook's parameter is
  // typed with the app's copy of React Query, which this client is not.
  useEffect(
    () =>
      daemon.subscribeEvents((event) => {
        if (event.event !== "runner.updated") return;
        queryClient.setQueryData(runnerStatusKey(event.data.settings.project), event.data);
      }),
    [],
  );

  useEffect(() => {
    const handler = () => setScene(sceneInHash());
    window.addEventListener("hashchange", handler);
    return () => window.removeEventListener("hashchange", handler);
  }, []);

  // Receive theme from parent landing page
  useEffect(() => {
    const handler = (e: MessageEvent) => {
      if (e.data?.type !== "wf-theme" || !e.data?.theme) return;
      const t = e.data.theme as { colors: Record<string,string>; mode: string; id: string };
      const root = document.documentElement;
      for (const [k, v] of Object.entries(t.colors)) root.style.setProperty(`--${k}`, v);
      root.dataset.theme = t.id;
      root.classList.toggle("dark", t.mode === "dark");
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);

  // The landing page's Pause, Play and Replay buttons.
  const playback = useRef<Playback | null>(null);
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== "wf-demo") return;
      const action = event.data.action as unknown;
      if (action === "pause" || action === "play" || action === "replay") playback.current?.[action]();
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);

  const started = useRef(scene);
  useEffect(() => {
    if (started.current !== scene) {
      started.current = scene;
      startScene(scene);
    }
    // A scene that opens a file forces the Files surface on the way through,
    // which is not where its story starts. Put it back once consumed.
    const frame = requestAnimationFrame(() =>
      useUi.setState({ activeSurface: scene.surface ?? DEFAULT_TASK_SURFACE }),
    );
    let stopExpanding = expandTasks(scene.expand ?? []);
    const run = playScene(scene, {
      onPlaying: (playing) => {
        if (window.parent === window) return;
        window.parent.postMessage({ playing, type: "wf-demo" }, window.location.origin);
      },
      perform: (beat) => {
        if ("press" in beat) return pressWithPointer(beat.press);
        if ("event" in beat) daemon.demoEvent(beat.event);
        else if ("ui" in beat) useUi.setState(beat.ui);
        else {
          beat.world();
          void queryClient.invalidateQueries({ queryKey: ["pull"] });
        }
        return undefined;
      },
      restart: () => {
        startScene(scene, true);
        stopExpanding();
        stopExpanding = expandTasks(scene.expand ?? []);
      },
    });
    playback.current = run;
    // `pressWithPointer` sends neither of these, so they are always the visitor's.
    window.addEventListener("pointerdown", run.yieldToVisitor, true);
    window.addEventListener("keydown", run.yieldToVisitor, true);
    return () => {
      window.removeEventListener("pointerdown", run.yieldToVisitor, true);
      window.removeEventListener("keydown", run.yieldToVisitor, true);
      stopExpanding();
      run.stop();
      cancelAnimationFrame(frame);
    };
  }, [scene]);

  const openTask = live.tasks.find((task) => task.id === openTaskId) ?? null;
  const projectNames = live.projects.map((project) => project.name);
  const openTaskInDemo = (id: string) => useUi.getState().openTask(id);
  const noop = () => {};

  const closeTask = () => useUi.getState().openTask(null);
  // `App`'s mode switch, minus Automations: the demo has no view for it.
  const selectMode = (mode: SidebarMode) => {
    if (mode === "automations") return;
    const ui = useUi.getState();
    ui.setSidebarMode(mode);
    if (mode === "tasks") {
      const last = live.tasks.some((task) => task.id === ui.lastTaskId) ? ui.lastTaskId : null;
      ui.selectTasksSegment(last ?? scene.openTaskId);
    } else ui.setView(mode);
  };

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <div className="flex h-full w-full overflow-hidden bg-chrome text-foreground">
          <aside
            style={{ width: RAIL_WIDTH + sidebarWidth }}
            className="flex h-full min-h-0 shrink-0 flex-col overflow-hidden"
          >
            <Sidebar
              collapsed={false}
              connection="connected"
              mode={sidebarMode}
              onAddProject={noop}
              onNewTask={noop}
              onOpenProject={noop}
              onOpenSettings={noop}
              onOpenTask={openTaskInDemo}
              onSelectMode={selectMode}
              onToggleCollapsed={noop}
              openTaskId={openTaskId}
              state={daemon.getState()}
              view={view}
              windowButtons={false}
            />
          </aside>
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <AppHeader
              composing={false}
              onCloseTask={closeTask}
              onOpenTask={openTaskInDemo}
              openTask={openTask}
              snapshot={live}
              view={view}
              windowButtonsInset={false}
            />
            {openTask && <SplitLine />}
            {/* `AppContent`'s card, inlined: importing that module would pull
                every lazy route, Settings and project config included. */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-tl-lg border-l border-t border-border/70 bg-background">
              <main
                className={
                  openTask ? "min-h-0 flex-1 overflow-hidden" : "min-h-0 flex-1 overflow-hidden p-2"
                }
              >
                {openTask ? (
                  <TaskDetail
                    key={openTask.id}
                    onOpenPush={noop}
                    onOpenTask={openTaskInDemo}
                    snapshot={live}
                    task={openTask}
                  />
                ) : view === "team" ? (
                  <Team
                    onNewTask={noop}
                    onOpenTask={(id) => useUi.getState().revealTask(id)}
                    snapshot={live}
                  />
                ) : view === "inbox" ? (
                  <InboxView
                    listInSidebar={sidebarMode === "inbox"}
                    onAddProject={noop}
                    projects={projectNames}
                  />
                ) : null}
              </main>
            </div>
          </div>
        </div>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
