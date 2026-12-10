import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  check,
  prepareUpdateHandoff,
  quitCheck,
  relaunch,
  resumeAfterFailedUpdate,
  stopRuntimeForUpdate,
  toastError,
  update,
} = vi.hoisted(() => ({
  check: vi.fn<() => Promise<unknown>>(),
  prepareUpdateHandoff: vi.fn<() => Promise<never>>(),
  quitCheck: vi.fn<() => Promise<unknown>>(),
  relaunch: vi.fn<() => Promise<void>>(async () => {}),
  resumeAfterFailedUpdate: vi.fn<() => void>(),
  stopRuntimeForUpdate: vi.fn<() => Promise<void>>(async () => {}),
  toastError: vi.fn<(message: string, options?: unknown) => void>(),
  update: {
    body: "Safer updates",
    download: vi.fn<() => Promise<void>>(async () => {}),
    install: vi.fn<() => Promise<void>>(async () => {}),
    version: "0.2.0",
  },
}));

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.1.0" }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch }));
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@/daemon", () => ({
  daemon: {
    prepareUpdateHandoff,
    quitCheck,
    resumeAfterFailedUpdate,
    stopRuntimeForUpdate,
    waitForDisconnect: vi.fn<() => Promise<void>>(async () => {}),
  },
}));

import { useUi } from "@/store/ui";

import { AUTO_CHECK_INTERVAL_MS, DesktopUpdater } from "./updater";

describe("DesktopUpdater", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    check.mockResolvedValue(update);
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      value: {},
    });
  });

  it("explains that the update feed is unavailable before the first desktop release", async () => {
    check.mockRejectedValueOnce(new Error("Could not fetch a valid release JSON from the remote"));
    const updater = new DesktopUpdater();

    await updater.check();

    expect(updater.getState()).toMatchObject({
      error:
        "The published update feed is not available yet. This is expected before the first signed desktop release is published; try again later.",
      status: "error",
    });
  });

  it("keeps a downloaded update ready when daemon handoff is refused", async () => {
    prepareUpdateHandoff.mockRejectedValueOnce(new Error("external daemon"));
    const updater = new DesktopUpdater();

    await updater.check();
    await updater.download();
    await updater.installAndRestart();

    expect(updater.getState()).toMatchObject({
      error: "external daemon",
      nextVersion: "0.2.0",
      status: "ready",
    });
    expect(update.install).not.toHaveBeenCalled();
    expect(resumeAfterFailedUpdate).toHaveBeenCalledOnce();
    expect(toastError).toHaveBeenCalledWith("Update not installed", {
      description: "external daemon",
    });
  });

  async function readyUpdater() {
    const updater = new DesktopUpdater();
    await updater.check();
    await updater.download();
    return updater;
  }

  describe("when work is running", () => {
    beforeEach(() => {
      prepareUpdateHandoff.mockResolvedValue({
        ready: false,
        blockers: ["1 agent task(s)"],
      } as never);
      quitCheck.mockResolvedValue({
        blockers: ["1 agent task(s)", "2 service(s) are running"],
        owned: true,
      });
    });

    it("asks before stopping it, listing everything a stop would end", async () => {
      const updater = await readyUpdater();

      await updater.installAndRestart();

      expect(updater.getState()).toMatchObject({
        blockers: ["1 agent task(s)", "2 service(s) are running"],
        status: "ready",
      });
      expect(stopRuntimeForUpdate).not.toHaveBeenCalled();
      expect(update.install).not.toHaveBeenCalled();
    });

    it("stops the runtime, then installs and relaunches on confirm", async () => {
      const updater = await readyUpdater();
      await updater.installAndRestart();

      await updater.confirmStopAndInstall();

      expect(stopRuntimeForUpdate).toHaveBeenCalledOnce();
      expect(stopRuntimeForUpdate.mock.invocationCallOrder[0]).toBeLessThan(
        update.install.mock.invocationCallOrder[0],
      );
      expect(relaunch).toHaveBeenCalledOnce();
    });

    it("keeps everything running and the update ready on cancel", async () => {
      const updater = await readyUpdater();
      await updater.installAndRestart();

      updater.cancelInstall();

      expect(updater.getState().blockers).toBeUndefined();
      expect(updater.getState().status).toBe("ready");
      expect(stopRuntimeForUpdate).not.toHaveBeenCalled();
      expect(update.install).not.toHaveBeenCalled();
    });

    it("says why when the runtime cannot be stopped", async () => {
      stopRuntimeForUpdate.mockRejectedValueOnce(
        new Error("This daemon was started outside the desktop app."),
      );
      const updater = await readyUpdater();
      await updater.installAndRestart();

      await updater.confirmStopAndInstall();

      expect(updater.getState()).toMatchObject({
        blockers: undefined,
        error: "This daemon was started outside the desktop app.",
        status: "ready",
      });
      expect(update.install).not.toHaveBeenCalled();
      expect(resumeAfterFailedUpdate).toHaveBeenCalledOnce();
      expect(toastError).toHaveBeenCalledOnce();
    });
  });

  it("downloads and continues into the install from one call", async () => {
    prepareUpdateHandoff.mockResolvedValueOnce({ ready: true, blockers: [] } as never);
    const updater = new DesktopUpdater();
    await updater.check();

    await updater.downloadAndInstall();

    expect(update.download).toHaveBeenCalledOnce();
    expect(update.install).toHaveBeenCalledOnce();
  });

  it("saves the release notes with the version it is about to install", async () => {
    prepareUpdateHandoff.mockResolvedValueOnce({ ready: true, blockers: [] } as never);
    const updater = new DesktopUpdater();

    await updater.check();
    await updater.download();
    await updater.installAndRestart();

    expect(update.install).toHaveBeenCalledOnce();
    expect(useUi.getState().pendingRelease).toEqual({
      version: "0.2.0",
      fromVersion: "0.1.0",
      notes: "Safer updates",
    });
  });

  describe("startAutoCheck", () => {
    /** Lets the updater's own awaits (initialize, the dynamic imports) settle
     *  — fake timers do not advance them on their own. */
    const settle = () => vi.advanceTimersByTimeAsync(0);

    beforeEach(() => {
      vi.useFakeTimers();
      check.mockResolvedValue(null);
      window.localStorage.clear();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps checking on every interval, not just at launch", async () => {
      const updater = new DesktopUpdater();
      updater.startAutoCheck();
      await settle();
      expect(check).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS);
      await settle();
      expect(check).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS);
      await settle();
      expect(check).toHaveBeenCalledTimes(3);
    });

    it("records the last check so a relaunch waits out the remainder", async () => {
      await new DesktopUpdater().check();
      expect(Number(window.localStorage.getItem("warpforge.update.lastCheck"))).toBe(Date.now());

      const relaunched = new DesktopUpdater();
      relaunched.startAutoCheck();
      await settle();
      expect(check).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS);
      await settle();
      expect(check).toHaveBeenCalledTimes(2);
    });

    it("records the last check even when the feed fails", async () => {
      check.mockRejectedValue(new Error("feed unreachable"));
      const updater = new DesktopUpdater();

      await updater.check();

      expect(updater.getState().status).toBe("error");
      expect(Number(window.localStorage.getItem("warpforge.update.lastCheck"))).toBe(Date.now());
    });

    it("never interrupts an update the user is already acting on", async () => {
      check.mockResolvedValue(update);
      const updater = new DesktopUpdater();
      updater.startAutoCheck();
      await settle();
      expect(updater.getState().status).toBe("available");

      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS * 3);
      await settle();
      expect(check).toHaveBeenCalledTimes(1);
    });

    it("starts one schedule however many callers ask", async () => {
      const updater = new DesktopUpdater();
      updater.startAutoCheck();
      updater.startAutoCheck();
      updater.startAutoCheck();
      await settle();
      expect(check).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS);
      await settle();
      expect(check).toHaveBeenCalledTimes(2);
    });

    it("does nothing outside the desktop shell", async () => {
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
      const updater = new DesktopUpdater();
      await updater.initialize();

      updater.startAutoCheck();
      await vi.advanceTimersByTimeAsync(AUTO_CHECK_INTERVAL_MS * 2);

      expect(check).not.toHaveBeenCalled();
    });
  });
});
