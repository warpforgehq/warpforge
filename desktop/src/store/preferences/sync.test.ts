import { expect, it, vi } from "vitest";

import type { DaemonState } from "@/daemon";
import type { DesktopPrefs } from "@/lib/settingsBundle/desktopPrefs";
import { channelKey } from "@/lib/teamChannels";
import { EMPTY_SNAPSHOT, type DaemonEvent } from "@/protocol";
import { usePanelLayout } from "@/store/panelLayout";
import { usePins } from "@/store/pins";
import { useUi } from "@/store/ui";
import { useVoice } from "@/store/voice";

import { flushDesktopPreferences, prepareDesktopPreferences } from "./sync";

it("reconciles cached preferences and retries only new portable changes after reconnect", async () => {
  vi.useFakeTimers();
  try {
    useUi.setState({ openTaskId: "local", fontSize: 17 });
    useVoice.setState({ device: "local microphone" });
    const task = { kind: "task", id: "local" } as const;
    const space = { kind: "space", id: "local space" } as const;
    const smith = { kind: "smith", id: "local smith" } as const;
    const namedChannel = {
      kind: "channel",
      id: channelKey("repo", "ch_local"),
      name: "dev",
    } as const;
    const general = { kind: "channel", id: channelKey("repo"), name: "general" } as const;
    const project = { kind: "project", id: "repo" } as const;
    usePins.setState({ pins: [task, space, smith, namedChannel, general] });

    let connected = false;
    let desktop: DesktopPrefs = {
      ui: { fontSize: 19, theme: "daemon" },
      pins: [
        project,
        general,
        { kind: "space", id: "foreign space" },
        { kind: "smith", id: "foreign smith" },
      ],
    };
    let stateChanged: () => void = () => {};
    let eventReceived: (event: DaemonEvent) => void = () => {};
    const client = {
      usesDemoSettings: false,
      getState: () =>
        ({
          connection: connected ? "connected" : "disconnected",
          snapshot: EMPTY_SNAPSHOT,
        }) as DaemonState,
      subscribe: (listener: () => void) => {
        stateChanged = listener;
        return () => {};
      },
      subscribeEvents: (listener: (event: DaemonEvent) => void) => {
        eventReceived = listener;
        return () => {};
      },
      getDesktopSettings: vi.fn<() => Promise<DesktopPrefs>>(async () => desktop),
      subscribeDesktopSettings: vi.fn<() => Promise<void>>(async () => {
        if (!connected) throw new Error("offline");
      }),
      patchDesktopSettings: vi.fn<(patch: DesktopPrefs, migrate?: boolean) => Promise<void>>(
        async (patch, migrate) => {
          if (migrate) return;
          desktop = { ...desktop, ...patch, ui: { ...desktop.ui, ...patch.ui } };
        },
      ),
    };

    prepareDesktopPreferences()(client);
    expect(useUi.getState().fontSize).toBe(17);
    useUi.setState({ newTaskSmith: "local smith" });
    usePanelLayout.setState({ chatOnRight: true });
    connected = true;
    stateChanged();
    await flushDesktopPreferences();

    expect(client.patchDesktopSettings).toHaveBeenCalledTimes(2);
    expect(client.patchDesktopSettings.mock.calls[0]?.[0].ui?.fontSize).toBe(17);
    expect(client.patchDesktopSettings.mock.calls[0]?.[0].pins).toEqual([
      task,
      space,
      smith,
      namedChannel,
      general,
    ]);
    expect(client.patchDesktopSettings).toHaveBeenLastCalledWith({ panels: { chatOnRight: true } });
    expect(useUi.getState()).toMatchObject({
      fontSize: 19,
      theme: "daemon",
      openTaskId: "local",
      newTaskSmith: "local smith",
    });
    expect(useVoice.getState().device).toBe("local microphone");
    expect(usePins.getState().pins).toEqual(desktop.pins);

    // This Mac has no matching project, space or Smith; project pins are only hidden.
    usePins.getState().prune((pin) => !["project", "space", "smith"].includes(pin.kind));
    expect(usePins.getState().pins).toEqual([project, general]);
    await flushDesktopPreferences();
    expect(client.patchDesktopSettings).toHaveBeenLastCalledWith({ pins: [project, general] });

    usePins.getState().toggle(general);
    await flushDesktopPreferences();
    expect(client.patchDesktopSettings).toHaveBeenLastCalledWith({ pins: [project] });
    expect(desktop.pins).toEqual([project]);

    connected = false;
    stateChanged();
    useUi.getState().setFontSize(20);
    await expect(flushDesktopPreferences()).rejects.toThrow("offline");
    useUi.getState().setFontSize(21);
    desktop = { ...desktop, ui: { ...desktop.ui, theme: "edited" } };
    connected = true;
    stateChanged();
    await flushDesktopPreferences();

    expect(client.subscribeDesktopSettings).toHaveBeenCalledTimes(3);
    expect(client.patchDesktopSettings).toHaveBeenLastCalledWith({ ui: { fontSize: 21 } });
    expect(useUi.getState()).toMatchObject({ fontSize: 21, theme: "edited" });

    desktop = { ...desktop, pins: [] };
    eventReceived({ event: "settings.changed", data: {} });
    await vi.runOnlyPendingTimersAsync();
    expect(usePins.getState().pins).toEqual([]);
    expect(localStorage.getItem("wf-settings-outbox")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("restores every rail pin from the daemon after the WebView storage is cleared", async () => {
  const pins = [
    { kind: "task", id: "t_1" },
    { kind: "space", id: "sp_1" },
    { kind: "project", id: "repo" },
    { kind: "smith", id: "sm_1" },
    { kind: "channel", id: channelKey("repo", "ch_1"), name: "dev" },
  ] as const;
  let desktop: DesktopPrefs = {};
  const client = {
    usesDemoSettings: false,
    getState: () => ({ connection: "connected", snapshot: EMPTY_SNAPSHOT }) as DaemonState,
    subscribe: () => () => {},
    subscribeEvents: () => () => {},
    getDesktopSettings: async () => desktop,
    subscribeDesktopSettings: async () => {},
    patchDesktopSettings: async (patch: DesktopPrefs) => {
      desktop = { ...desktop, ...patch };
    },
  };
  const launch = async () => {
    vi.resetModules();
    const { usePins: pinStore } = await import("@/store/pins");
    const sync = await import("./sync");
    sync.prepareDesktopPreferences()(client);
    await sync.flushDesktopPreferences();
    return { pinStore, flush: sync.flushDesktopPreferences };
  };

  const first = await launch();
  for (const pin of pins) first.pinStore.getState().toggle(pin);
  await first.flush();
  expect(desktop.pins).toEqual(pins);

  localStorage.clear();
  const second = await launch();
  expect(second.pinStore.getState().pins).toEqual(pins);
});
