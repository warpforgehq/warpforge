import { beforeEach, describe, expect, it } from "vitest";

import { useTabs } from "./tabs";

const tabs = () => useTabs.getState();

beforeEach(() => {
  useTabs.setState({ open: [], closed: [], pinned: [] });
});

describe("task tabs", () => {
  it("adds a tab once, right of the one it was opened from", () => {
    tabs().ensure("a");
    tabs().ensure("b");
    tabs().ensure("c", "a");
    tabs().ensure("a");
    expect(tabs().open).toEqual(["a", "c", "b"]);
  });

  it("closing hands over to the right neighbour, else the left, else nothing", () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    expect(tabs().close("b")).toBe("c");
    expect(tabs().close("c")).toBe("a");
    expect(tabs().close("a")).toBeNull();
    expect(tabs().close("missing")).toBeNull();
  });

  it("reopens the last closed tab whose task still exists", () => {
    useTabs.setState({ open: ["a", "b", "c"] });
    tabs().close("a");
    tabs().close("b");
    expect(tabs().reopen((id) => id !== "b")).toBe("a");
    expect(tabs().open).toEqual(["c", "a"]);
    expect(tabs().reopen((id) => id !== "b")).toBeNull();
  });

  it("moves a tab and drops tabs whose task is gone", () => {
    useTabs.setState({ open: ["a", "b", "c"], closed: ["d"], pinned: [] });
    tabs().move("c", 0);
    expect(tabs().open).toEqual(["c", "a", "b"]);
    tabs().prune((id) => id !== "a" && id !== "d");
    expect(tabs().open).toEqual(["c", "b"]);
    expect(tabs().closed).toEqual([]);
  });

  it("closes many into history without touching pinned tabs", () => {
    useTabs.setState({ open: ["a", "b", "c"], closed: [], pinned: ["a"] });
    tabs().closeMany(["a", "c", "b"]);
    expect(tabs().open).toEqual(["a"]);
    expect(tabs().closed).toEqual(["c", "b"]);
  });

  it("keeps pinned tabs first and clamps moves across the boundary", () => {
    useTabs.setState({ open: ["a", "b", "c"], closed: [], pinned: ["a"] });
    tabs().pin("c");
    expect(tabs().open).toEqual(["a", "c", "b"]);
    tabs().move("b", 0);
    expect(tabs().open).toEqual(["a", "c", "b"]);
    tabs().move("c", 3);
    expect(tabs().open).toEqual(["a", "c", "b"]);
    tabs().unpin("a");
    expect(tabs().open).toEqual(["c", "a", "b"]);
  });

  it("migrates version 1 storage with no pinned tabs", async () => {
    localStorage.setItem(
      "wf-tabs",
      JSON.stringify({ state: { open: ["a"], closed: ["b"] }, version: 1 }),
    );
    await useTabs.persist.rehydrate();
    expect(useTabs.getState()).toMatchObject({ open: ["a"], closed: ["b"], pinned: [] });
  });
});
