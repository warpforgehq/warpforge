import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_SNAPSHOT,
  type ClientRequestBody,
  type DaemonEvent,
  type Snapshot,
  type TaskInfo,
} from "../../../protocol";
import type { BrowserStateEvent, BrowserTitleEvent } from "./browserClient";

const stateHandlers = new Set<(e: BrowserStateEvent) => void>();
const titleHandlers = new Set<(e: BrowserTitleEvent) => void>();
const browser = {
  navigate: vi.fn<(tabId: string, url: string) => Promise<void>>(),
  open: vi.fn<(...args: unknown[]) => Promise<void>>(),
  close: vi.fn<(tabId: string) => Promise<void>>(),
  agentCall: vi.fn<(tabId: string, call: unknown, allowed: string[]) => Promise<unknown>>(),
  agentScreenshot: vi.fn<(tabId: string, allowed: string[]) => Promise<unknown>>(),
  htmlPreview:
    vi.fn<(html: string, width: number, fragment: string) => Promise<Record<string, unknown>>>(),
};

vi.mock("@/lib/platform", () => ({ IS_TAURI: true }));
vi.mock("./browserClient", () => ({
  NO_TAB: "no such browser tab",
  browser,
  onBrowserState: (fn: (e: BrowserStateEvent) => void) => {
    stateHandlers.add(fn);
    return Promise.resolve(() => stateHandlers.delete(fn));
  },
  onBrowserTitle: (fn: (e: BrowserTitleEvent) => void) => {
    titleHandlers.add(fn);
    return Promise.resolve(() => titleHandlers.delete(fn));
  },
}));

const { installBrowserAgent, resetAgentTabs, runBrowserRequest } = await import("./agentDriver");
const { clearBrowserSession, loadLiveBrowserSession, onBrowserTabChange, saveLiveBrowserSession } =
  await import("./browserSession");

type BrowserBody = Extract<ClientRequestBody, { kind: "browser" }>;

function request(action: BrowserBody["action"], task_id = "t_1"): BrowserBody {
  return {
    kind: "browser",
    project: "p",
    task_id,
    action,
    allowed_origins: ["http://localhost:4001"],
  };
}

const signal = () => new AbortController().signal;

/** A page load as the native view reports it. */
function loadPage(tabId: string, url: string) {
  for (const fn of [...stateHandlers]) fn({ tabId, url, loading: true });
  for (const fn of [...stateHandlers]) fn({ tabId, url, loading: false });
}

beforeEach(() => {
  let nextId = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `0-0-0-0-${++nextId}`);
  clearBrowserSession("p");
  resetAgentTabs();
  for (const mock of Object.values(browser)) mock.mockReset();
});

describe("runBrowserRequest", () => {
  it("every action after a navigate acts in the agent's tab, not the user's active one", async () => {
    // The user has their own tab open and active, as in the live test.
    saveLiveBrowserSession("p", {
      tabs: [
        {
          id: "p:user",
          url: "https://www.google.com/",
          title: "Google",
          loading: false,
          entries: [],
          pos: 0,
        },
      ],
      activeId: "p:user",
    });
    const shown: string[] = [];
    const off = onBrowserTabChange("p", (change) => {
      if (change.kind === "show") shown.push(change.tab.id);
    });
    browser.navigate.mockRejectedValue("no such browser tab");
    browser.open.mockImplementation(async (...args) => {
      queueMicrotask(() => loadPage(args[0] as string, "http://localhost:4001/"));
    });
    browser.agentCall.mockImplementation(async (tabId) => ({
      tab: tabId,
      url: "http://localhost:4001/",
      title: "Home",
      origin: "http://localhost:4001",
    }));

    const nav = (await runBrowserRequest(
      request({ action: "navigate", url: "http://localhost:4001/" }),
      signal(),
    )) as { tab: string; loading: boolean };
    await runBrowserRequest(request({ action: "snapshot" }), signal());
    await runBrowserRequest(request({ action: "click", ref: "e2" }), signal());
    off();

    expect(nav.tab).not.toBe("p:user");
    expect(nav.loading).toBe(false);
    expect(browser.open).toHaveBeenCalledWith(
      nav.tab,
      "http://localhost:4001/",
      expect.anything(),
      false,
      true,
    );
    const acted = browser.agentCall.mock.calls.map(([tabId]) => tabId);
    expect(new Set(acted)).toEqual(new Set([nav.tab]));
    expect(browser.agentCall).toHaveBeenCalledWith(nav.tab, { action: "click", ref: "e2" }, [
      "http://localhost:4001",
    ]);
    expect(shown).toEqual([nav.tab]);
    expect(loadLiveBrowserSession("p")?.activeId).toBe(nav.tab);
    expect(loadLiveBrowserSession("p")?.tabs.map((t) => t.id)).toEqual(["p:user", nav.tab]);
  });

  it("a page that never loads is reported as not loaded, with what the tab still shows", async () => {
    vi.useFakeTimers();
    try {
      browser.navigate.mockRejectedValue("no such browser tab");
      browser.open.mockResolvedValue();
      browser.agentCall.mockResolvedValue({ url: "about:blank", origin: "null" });
      const pending = runBrowserRequest(
        request({ action: "navigate", url: "http://localhost:4400/" }),
        signal(),
      );
      await vi.advanceTimersByTimeAsync(5_000);
      const result = (await pending) as { loading: boolean; url: string; requested: string };
      expect(result.loading).toBe(true);
      expect(result.url).toBe("about:blank");
      expect(result.requested).toBe("http://localhost:4400/");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a page action before any navigate says to navigate first", async () => {
    saveLiveBrowserSession("p", {
      tabs: [
        {
          id: "p:user",
          url: "https://www.google.com/",
          title: "",
          loading: false,
          entries: [],
          pos: 0,
        },
      ],
      activeId: "p:user",
    });
    await expect(runBrowserRequest(request({ action: "snapshot" }), signal())).rejects.toThrow(
      "browser_navigate",
    );
    expect(browser.agentCall).not.toHaveBeenCalled();
  });

  it("a closed agent tab is forgotten and the agent is told to navigate again", async () => {
    browser.navigate.mockImplementation(async (tabId, url) => loadPage(tabId, url));
    browser.agentCall.mockResolvedValueOnce({ url: "http://localhost:4001/" });
    await runBrowserRequest(
      request({ action: "navigate", url: "http://localhost:4001/" }),
      signal(),
    );

    browser.agentScreenshot.mockRejectedValue("no such browser tab");
    await expect(runBrowserRequest(request({ action: "screenshot" }), signal())).rejects.toThrow(
      "was closed",
    );
    await expect(runBrowserRequest(request({ action: "console" }), signal())).rejects.toThrow(
      "browser_navigate",
    );
  });

  it("keeps concurrent tasks on their own pages and reuses each task's tab", async () => {
    const urls = new Map<string, string>();
    const load = (tabId: string, url: string) => {
      urls.set(tabId, url);
      loadPage(tabId, url);
    };
    browser.navigate.mockImplementation(async (tabId, url) => {
      if (!urls.has(tabId)) throw new Error("no such browser tab");
      load(tabId, url);
    });
    browser.open.mockImplementation(async (tabId, url) => load(String(tabId), String(url)));
    browser.agentCall.mockImplementation(async (tabId) => ({ url: urls.get(tabId) }));
    browser.agentScreenshot.mockImplementation(async (tabId) => ({ url: urls.get(tabId) }));
    const first = "http://localhost:4001/first";
    const second = "http://localhost:4001/second";
    const [nav1, nav2] = await Promise.all([
      runBrowserRequest(request({ action: "navigate", url: first }), signal()),
      runBrowserRequest(request({ action: "navigate", url: second }, "t_2"), signal()),
    ]);
    expect(nav1).toMatchObject({ url: first });
    expect(nav2).toMatchObject({ url: second });
    expect(browser.open.mock.calls[0][0]).not.toBe(browser.open.mock.calls[1][0]);
    await expect(runBrowserRequest(request({ action: "snapshot" }), signal())).resolves.toEqual({
      url: first,
    });
    await expect(
      runBrowserRequest(request({ action: "screenshot" }, "t_2"), signal()),
    ).resolves.toEqual({ url: second });
    await expect(
      runBrowserRequest(request({ action: "snapshot" }, "t_3"), signal()),
    ).rejects.toThrow("browser_navigate");
    await expect(
      runBrowserRequest(request({ action: "navigate", url: first }), signal()),
    ).resolves.toEqual(nav1);
    expect(browser.open).toHaveBeenCalledTimes(2);
  });

  it("closes finished tasks' tabs even when a native open is still in flight", async () => {
    const listeners = new Set<(event: DaemonEvent) => void>();
    const emit = (event: DaemonEvent) => listeners.forEach((listener) => listener(event));
    const task: TaskInfo = {
      id: "t_1",
      project: "p",
      status: "running",
      prompt: "",
      agent: "",
      tags: [],
      title: "",
      createdAt: 0,
      updatedAt: 0,
      filesChanged: 0,
      blockedReason: null,
    };
    const other = { ...task, id: "t_2" };
    const snapshot: Snapshot = {
      ...EMPTY_SNAPSHOT,
      projects: [{ name: "p", path: "/p", portRange: [4000, 4099], declaredServices: [] }],
      tasks: [task, other],
    };
    const reply = vi.fn<(method: string, params?: unknown) => Promise<void>>().mockResolvedValue();
    installBrowserAgent({
      request: reply,
      subscribe: () => () => {},
      subscribeEvents: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getState: () => ({
        connection: "connected",
        snapshot,
        snapshotReady: true,
      }),
    });
    browser.navigate.mockRejectedValue(new Error("no such browser tab"));
    let finishOpening = () => {};
    const url = "http://localhost:4001/";
    browser.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOpening = resolve;
        }),
    );
    browser.open.mockImplementation(async (tabId) => loadPage(String(tabId), url));
    browser.agentCall.mockResolvedValue({ url });
    const navigate = (taskId: string) =>
      emit({
        event: "client.request",
        data: {
          request_id: taskId,
          timeout_ms: 30_000,
          body: request({ action: "navigate", url }, taskId),
        },
      });
    navigate("t_1");
    navigate("t_2");
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalledTimes(2));
    const [firstTab, otherTab] = browser.open.mock.calls.map(([id]) => id);
    await vi.waitFor(() => expect(loadLiveBrowserSession("p")?.activeId).toBe(otherTab));
    task.status = "done";
    emit({ event: "task.updated", data: task });
    expect(browser.close).not.toHaveBeenCalled();
    finishOpening();
    await vi.waitFor(() => expect(browser.close).toHaveBeenCalledExactlyOnceWith(firstTab));
    expect(loadLiveBrowserSession("p")?.tabs.map((tab) => tab.id)).toEqual([otherTab]);
    expect(browser.agentCall.mock.calls.every(([id]) => id === otherTab)).toBe(true);
    navigate("t_1");
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("client.reply", {
        request_id: "t_1",
        error: "This task is no longer available for browser actions.",
      }),
    );
    expect(browser.open).toHaveBeenCalledTimes(2);
    emit({ event: "state.snapshot", data: { ...snapshot, tasks: [task] } });
    await vi.waitFor(() => expect(browser.close).toHaveBeenLastCalledWith(otherTab));
    expect(loadLiveBrowserSession("p")?.tabs).toEqual([]);
  });
});

describe("html previews", () => {
  const preview = (appearance?: "light" | "dark"): ClientRequestBody => ({
    kind: "html_preview",
    html: "<p>x</p>",
    width: 390,
    ...(appearance ? { appearance } : {}),
  });
  const themeIn = (fragment: string) =>
    JSON.parse(decodeURIComponent(fragment.replace("#wf-theme=", ""))) as { appearance: string };

  it("are captured in the asked appearance, or the app's own, without a browser tab", async () => {
    browser.htmlPreview.mockResolvedValue({ data: "iVBO", contentHeight: 300 });

    const light = await runBrowserRequest(preview("light"), signal());
    const [html, width, fragment] = browser.htmlPreview.mock.calls[0];
    expect([html, width]).toEqual(["<p>x</p>", 390]);
    expect(themeIn(fragment).appearance).toBe("light");
    expect(light).toEqual({ data: "iVBO", contentHeight: 300, appearance: "light" });

    const own = await runBrowserRequest(preview(), signal());
    expect(themeIn(browser.htmlPreview.mock.calls[1][2]).appearance).toBe("dark");
    expect(own).toMatchObject({ appearance: "dark" });
    expect(browser.open).not.toHaveBeenCalled();
  });
});
