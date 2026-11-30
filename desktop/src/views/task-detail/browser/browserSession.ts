/**
 * The open tabs, remembered per project across restarts.
 *
 * The native content webviews do not survive a restart, but the login cookies
 * do; persisting the tab list lets the browser reopen the same pages into that
 * still-logged-in session. Scoped per project — unrelated projects never share
 * a browser — and cleared when a project is removed.
 *
 * Tiny data, so localStorage rather than a migration of the IndexedDB session
 * schema; the per-project key is what makes cleanup a single `remove`.
 */
import type { BrowserTab } from "./useBrowserTabs";

const PREFIX = "warpforge.browser.";

export interface PersistedTab {
  id: string;
  url: string;
}

export interface BrowserSession {
  tabs: PersistedTab[];
  activeId: string | null;
}

export interface LiveBrowserSession {
  tabs: BrowserTab[];
  activeId: string | null;
}

/** The tabs as last rendered, for this app run. A remounted pane reuses the
 *  still-open webviews, which report no new title or history, so it takes
 *  those from here rather than from the saved session. */
const live = new Map<string, LiveBrowserSession>();

export function loadLiveBrowserSession(project: string): LiveBrowserSession | null {
  return live.get(project) ?? null;
}

export function saveLiveBrowserSession(project: string, session: LiveBrowserSession): void {
  live.set(project, session);
  const tabs: PersistedTab[] = [];
  for (const { id, url, agentOwned } of session.tabs) {
    if (!agentOwned) tabs.push({ id, url });
  }
  const preferred = session.tabs.find((tab) => tab.id === session.activeId)?.agentOwned
    ? loadBrowserSession(project)?.activeId
    : session.activeId;
  const activeId = tabs.find((tab) => tab.id === preferred)?.id ?? tabs[0]?.id ?? null;
  saveBrowserSession(project, { tabs, activeId });
}

function keyFor(project: string): string {
  return `${PREFIX}${project}`;
}

export function loadBrowserSession(project: string): BrowserSession | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(keyFor(project));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BrowserSession;
    if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveBrowserSession(project: string, session: BrowserSession): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(keyFor(project), JSON.stringify(session));
  } catch {
    // A full or disabled store just means tabs are not remembered.
  }
}

/** Called when a project is removed, so its tabs do not outlive it. */
export function clearBrowserSession(project: string): void {
  live.delete(project);
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(keyFor(project));
}

/** The project a tab belongs to: tab ids are `<project>:<uuid>`. */
function projectOf(tabId: string): string {
  return tabId.slice(0, tabId.lastIndexOf(":"));
}

/**
 * Record a page a tab moved to while no pane was tracking it, as when an agent
 * drives the browser in the background, so a pane mounted later shows that
 * page instead of the one it last rendered.
 * @param tabId the tab
 * @param page the tab's new address or title
 */
export function recordTabPage(tabId: string, page: { url?: string; title?: string }): void {
  const project = projectOf(tabId);
  const current = live.get(project);
  if (current?.tabs.some((t) => t.id === tabId)) {
    const tabs = current.tabs.map((t) => (t.id === tabId ? { ...t, ...page } : t));
    live.set(project, { ...current, tabs });
  }
  const saved = loadBrowserSession(project);
  if (page.url && saved?.tabs.some((t) => t.id === tabId)) {
    const url = page.url;
    const tabs = saved.tabs.map((t) => (t.id === tabId ? { ...t, url } : t));
    saveBrowserSession(project, { ...saved, tabs });
  }
}

type TabToShow = { id: string; url: string; title: string; agentOwned?: true };
type TabChange = { kind: "show"; tab: TabToShow } | { kind: "remove"; id: string };
type TabListener = (change: TabChange) => void;
const tabListeners = new Map<string, Set<TabListener>>();

/**
 * Follow tabs opened or removed outside the pane.
 * @param project the project
 * @param listener called with a tab change
 * @returns stops following
 */
export function onBrowserTabChange(project: string, listener: TabListener): () => void {
  let listeners = tabListeners.get(project);
  if (!listeners) {
    listeners = new Set();
    tabListeners.set(project, listeners);
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Put a tab into the project's tab list and make it the active tab,
 * in a pane showing the project now and in one mounted later.
 * @param project the project
 * @param tab the tab and the address it is loading
 */
export function showBrowserTab(project: string, tab: TabToShow): void {
  const saved = loadBrowserSession(project);
  const current: LiveBrowserSession = live.get(project) ?? {
    tabs: (saved?.tabs ?? []).map((t) => ({
      id: t.id,
      url: t.url,
      title: "New tab",
      loading: false,
      entries: [t.url],
      pos: 0,
    })),
    activeId: saved?.activeId ?? null,
  };
  const known = current.tabs.some((t) => t.id === tab.id);
  const tabs = known
    ? current.tabs
    : [
        ...current.tabs,
        {
          ...tab,
          loading: true,
          entries: [tab.url],
          pos: 0,
        },
      ];
  saveLiveBrowserSession(project, { tabs, activeId: tab.id });
  for (const listener of tabListeners.get(project) ?? []) listener({ kind: "show", tab });
}

export function removeAgentTab(project: string, id: string): void {
  const current = live.get(project);
  if (!current?.tabs.some((tab) => tab.id === id)) return;
  const tabs = current.tabs.filter((tab) => tab.id !== id);
  const activeId = current.activeId === id ? (tabs[0]?.id ?? null) : current.activeId;
  saveLiveBrowserSession(project, { tabs, activeId });
  for (const listener of tabListeners.get(project) ?? []) listener({ kind: "remove", id });
}

/**
 * Open `url` in a new tab of the project's browser and make it the active tab.
 * @param project the project
 * @param url the address to load
 */
export function openUrlInBrowser(project: string, url: string): void {
  showBrowserTab(project, { id: `${project}:${crypto.randomUUID()}`, url, title: "New tab" });
}
