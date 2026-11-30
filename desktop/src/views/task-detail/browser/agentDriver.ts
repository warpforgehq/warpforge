/**
 * Runs the daemon's browser requests — an agent's `browser_*` tools — in the
 * task's agent tab. `browser_navigate` creates that tab on first use and
 * makes it the active tab; every later action uses it, whatever tab the user
 * switches to. The daemon decides which origins are allowed; the tab commands
 * check the page against that list before acting.
 */
import { serveClientRequests, type ClientRequestChannel } from "@/daemon/clientRequests";
import type { DaemonState } from "@/daemon/types";
import { IS_TAURI } from "@/lib/platform";

import { BROWSER_CAPABILITY, type ClientRequestBody } from "../../../protocol/browser";
import type { Snapshot } from "../../../protocol/events";
import type { TaskInfo } from "../../../protocol/tasks";
import { isNoTab, runBrowserAction } from "./agentActions";
import { browser, onBrowserState, onBrowserTitle, type BrowserStateEvent } from "./browserClient";
import { recordTabPage, removeAgentTab, showBrowserTab } from "./browserSession";
import { runHtmlPreview } from "./htmlPreview";

/** Where a tab the agent opens sits while no pane shows it; a pane that shows
 *  it moves it into place. */
const BACKGROUND_BOUNDS = { x: 0, y: 0, width: 1280, height: 800 };
/** A same-document navigation reports no load at all. */
const START_WAIT_MS = 4_000;
const LOAD_WAIT_MS = 20_000;

const NO_PAGE =
  "The agent has no browser tab yet. Open a page with browser_navigate first; list_runtime shows the project's service URLs.";
const CLOSED =
  "The agent's browser tab was closed. Open a page with browser_navigate to get a new one.";

interface AgentTab {
  id: string;
  project: string;
  lifetime: AbortController;
  queue: Promise<unknown>;
  opening?: Promise<void>;
}

const agentTabs = new Map<string, AgentTab>();

async function closeTaskTab(taskId: string): Promise<void> {
  const tab = agentTabs.get(taskId);
  if (!tab) return;
  agentTabs.delete(taskId);
  tab.lifetime.abort();
  removeAgentTab(tab.project, tab.id);
  // A close issued during native creation could run before the webview exists.
  await tab.opening?.catch(() => {});
  await browser.close(tab.id);
}

function retireTaskTab(taskId: string): void {
  void closeTaskTab(taskId).catch((error) =>
    console.warn("Could not close agent browser tab", error),
  );
}

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("Browser request cancelled");
}

/** Whether the tab finished a load it started, watched from before it starts. */
async function watchLoad(
  tabId: string,
  signal: AbortSignal,
): Promise<{
  done: Promise<"loaded" | "loading" | "idle">;
  stop: () => void;
}> {
  let started = false;
  let finish: (outcome: "loaded" | "loading" | "idle") => void = () => {};
  const done = new Promise<"loaded" | "loading" | "idle">((resolve) => {
    finish = resolve;
  });
  const off = await onBrowserState((e: BrowserStateEvent) => {
    if (e.tabId !== tabId) return;
    if (e.loading) started = true;
    else if (started) finish("loaded");
  });
  const timers = [
    window.setTimeout(() => {
      if (!started) finish("idle");
    }, START_WAIT_MS),
    window.setTimeout(() => finish("loading"), LOAD_WAIT_MS),
  ];
  const abort = () => finish("loading");
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort);
  const stop = () => {
    for (const timer of timers) window.clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    off();
  };
  return { done, stop };
}

interface PageReport {
  url?: string;
  title?: string;
  origin?: string;
}

/**
 * Load `url` in the task's agent tab, creating it out of sight when there
 * is none, and report what the tab shows afterwards — which is the old page
 * when the new one never loaded.
 */
async function navigate(tab: AgentTab, url: string, signal: AbortSignal): Promise<unknown> {
  const { id: tabId, project } = tab;
  const watch = await watchLoad(tabId, signal);
  try {
    checkCancelled(signal);
    try {
      await browser.navigate(tabId, url);
    } catch (error) {
      if (!isNoTab(error)) throw error;
      checkCancelled(signal);
      tab.opening = browser.open(tabId, url, BACKGROUND_BOUNDS, false, true);
      try {
        await tab.opening;
      } finally {
        delete tab.opening;
      }
    }
    checkCancelled(signal);
    showBrowserTab(project, { id: tabId, url, title: "Agent", agentOwned: true });
    const outcome = await watch.done;
    checkCancelled(signal);
    const page = (await browser.agentCall(tabId, { action: "origin" }, [])) as PageReport;
    checkCancelled(signal);
    const arrived = page.url?.split("#")[0] === url.split("#")[0];
    recordTabPage(tabId, {
      ...(page.url ? { url: page.url } : {}),
      ...(page.title ? { title: page.title } : {}),
    });
    return {
      ...page,
      tab: tabId,
      requested: url,
      loading: outcome === "loading" || (outcome === "idle" && !arrived),
    };
  } finally {
    watch.stop();
  }
}

/**
 * Do what one browser request asks, in the task's agent tab, or preview an
 * agent's HTML page.
 * @param body the daemon's request
 * @param signal aborted when the daemon stops waiting
 * @returns the result the daemon hands to the agent
 */
export async function runBrowserRequest(
  body: ClientRequestBody,
  signal: AbortSignal,
): Promise<unknown> {
  if (body.kind === "html_preview") return runHtmlPreview(body);
  const { action, allowed_origins: allowed, project, task_id: taskId } = body;
  if (!taskId) throw new Error("The browser tools need a Warpforge task");
  checkCancelled(signal);
  let tab = agentTabs.get(taskId);
  if (!tab) {
    if (action.action !== "navigate") throw new Error(NO_PAGE);
    tab = {
      id: `${project}:${crypto.randomUUID()}`,
      project,
      lifetime: new AbortController(),
      queue: Promise.resolve(),
    };
    agentTabs.set(taskId, tab);
  }
  if (tab.project !== project) throw new Error("The browser tab belongs to another project");

  // Keep loads and the page script's settle windows ordered within this tab.
  const active = tab;
  const result = tab.queue.then(async () => {
    checkCancelled(signal);
    checkCancelled(active.lifetime.signal);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort);
    active.lifetime.signal.addEventListener("abort", abort);
    try {
      if (action.action === "navigate")
        return await navigate(active, action.url, controller.signal);
      const page = await (action.action === "screenshot"
        ? browser.agentScreenshot(active.id, allowed)
        : runBrowserAction(active.id, action, allowed, controller.signal));
      checkCancelled(controller.signal);
      return page;
    } catch (error) {
      if (!isNoTab(error)) throw error;
      if (agentTabs.get(taskId) === active) retireTaskTab(taskId);
      return Promise.reject(new Error(CLOSED));
    } finally {
      signal.removeEventListener("abort", abort);
      active.lifetime.signal.removeEventListener("abort", abort);
    }
  });
  tab.queue = result.catch(() => {});
  return result;
}

/** Forget every agent tab, for tests. */
export function resetAgentTabs(): void {
  agentTabs.clear();
}

function ended(task: TaskInfo): boolean {
  return task.status === "done" || task.status === "interrupted";
}

function canUseBrowser(snapshot: Snapshot, taskId: string, project: string): boolean {
  return (
    snapshot.projects.some((candidate) => candidate.name === project) &&
    snapshot.tasks.some((task) => task.id === taskId && task.project === project && !ended(task))
  );
}

interface BrowserChannel extends ClientRequestChannel {
  getState(): Pick<DaemonState, "connection" | "snapshot" | "snapshotReady">;
}

/**
 * Serve the agents' browser tools from this app for as long as it runs, and
 * keep remembered tabs following pages that change while no pane shows them.
 * @param channel the daemon client
 */
export function installBrowserAgent(channel: BrowserChannel): void {
  if (!IS_TAURI) return;
  void onBrowserState(({ tabId, url }) => recordTabPage(tabId, { url }));
  void onBrowserTitle(({ tabId, title }) => {
    if (title) recordTabPage(tabId, { title });
  });
  channel.subscribeEvents((event) => {
    if (event.event === "task.removed" || (event.event === "task.updated" && ended(event.data))) {
      retireTaskTab(event.data.id);
    } else if (event.event === "project.removed") {
      for (const [taskId, tab] of agentTabs) {
        if (tab.project === event.data.name) retireTaskTab(taskId);
      }
    } else if (event.event === "state.snapshot") {
      // A resync can replace lifecycle events the client missed.
      for (const [taskId, tab] of agentTabs) {
        if (!canUseBrowser(event.data, taskId, tab.project)) retireTaskTab(taskId);
      }
    }
  });
  channel.subscribe(() => {
    if (channel.getState().connection === "disconnected") {
      for (const taskId of agentTabs.keys()) retireTaskTab(taskId);
    }
  });
  serveClientRequests(channel, BROWSER_CAPABILITY, async (body, signal) => {
    if (body.kind === "browser") {
      const { snapshot, snapshotReady } = channel.getState();
      if (snapshotReady && !canUseBrowser(snapshot, body.task_id, body.project)) {
        throw new Error("This task is no longer available for browser actions.");
      }
    }
    return runBrowserRequest(body, signal);
  });
}
