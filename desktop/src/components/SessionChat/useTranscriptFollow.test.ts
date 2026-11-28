import type { LegendListRef } from "@legendapp/list/react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useTranscriptFollow } from "./useTranscriptFollow";

function scroller() {
  const node = document.createElement("div");
  const content = document.createElement("div");
  const containers = document.createElement("div");
  content.append(containers);
  node.append(content);
  let top = 0;
  const writeTop = vi.fn<(value: number) => void>((value) => {
    top = Math.min(value, node.scrollHeight - node.clientHeight);
  });
  Object.defineProperty(node, "scrollHeight", { configurable: true, value: 900 });
  Object.defineProperty(node, "clientHeight", { value: 300 });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => top,
    set: writeTop,
  });
  return { containers, node, writeTop };
}

const nextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

async function mount(disclosureSettling = false) {
  const { containers, node, writeTop } = scroller();
  const hook = renderHook(() =>
    useTranscriptFollow({
      active: false,
      taskId: "t1",
      disclosureSettling,
      disclosureAnchorKey: { current: disclosureSettling ? "activity:work:a" : null },
    }),
  );
  hook.result.current.listRef.current = {
    getScrollableNode: () => node,
  } as unknown as LegendListRef;
  // The hook attaches its observers on an animation frame once the list ref is set.
  await nextFrame();
  return { containers, hook, node, writeTop };
}

async function commitHeight(containers: HTMLElement) {
  containers.style.height = "1200px";
  await act(() => Promise.resolve());
}

describe("useTranscriptFollow", () => {
  it("pins after resize delivery without waiting for the next frame", async () => {
    let resize!: () => void;
    const OriginalResizeObserver = ResizeObserver;
    globalThis.ResizeObserver = class extends OriginalResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        resize = () => callback([], this);
      }
    };
    try {
      const { containers, node, writeTop } = await mount();
      await act(async () => {
        resize();
        resize();
        expect(writeTop).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(node.scrollTop).toBe(600);
        expect(writeTop).toHaveBeenCalledTimes(1);
      });
      // A subsequent style notification for the same geometry needs no write.
      await commitHeight(containers);
      expect(writeTop).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it("pins to the end when the list commits a new content height while following", async () => {
    const { containers, node } = await mount();
    await commitHeight(containers);
    expect(node.scrollTop).toBe(600);
  });

  it("leaves the scroll alone while reading", async () => {
    const { containers, hook, node } = await mount();
    act(() => hook.result.current.onWheelCapture({ deltaY: -40 } as React.WheelEvent));
    await commitHeight(containers);
    expect(node.scrollTop).toBe(0);
  });

  it("leaves the scroll alone while a disclosure settles", async () => {
    const { containers, node } = await mount(true);
    await commitHeight(containers);
    expect(node.scrollTop).toBe(0);
  });
});
