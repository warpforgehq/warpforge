import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

import type { Dictation } from "./useDictation";

/** A press held at least this long is push-to-talk: releasing it stops. */
export const HOLD_THRESHOLD_MS = 300;

const owners: HTMLElement[] = [];
const modalSelector =
  'dialog[open], [aria-modal="true"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

function visible(element: HTMLElement): boolean {
  return (
    element.isConnected &&
    !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    (element.checkVisibility?.({ visibilityProperty: true }) ?? true)
  );
}

function shortcutOwner(): HTMLElement | undefined {
  const modal = Array.from(document.querySelectorAll<HTMLElement>(modalSelector))
    .filter(visible)
    .pop();
  const eligible = owners.filter((owner) => visible(owner) && (!modal || modal.contains(owner)));
  const focused = document.activeElement;
  const focusedOwner = [...eligible].reverse().find((owner) => owner.contains(focused));
  if (focusedOwner) return focusedOwner;
  if (
    (!modal || modal.contains(focused)) &&
    focused?.closest("input, textarea, [contenteditable=true]")
  ) {
    return undefined;
  }
  return eligible[eligible.length - 1];
}

export function isDictationShortcut(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.code === "KeyD";
}

/**
 * ⌘⇧D (Ctrl⇧D elsewhere): a tap toggles recording, a hold records until
 * release. Matches on the physical key so it works in any keyboard layout.
 * The focused composer wins. Otherwise use the topmost eligible composer.
 */
export function useDictationShortcut(
  dictation: Dictation,
  enabled: boolean,
  root: RefObject<HTMLElement | null>,
) {
  const latest = useRef(dictation);
  useLayoutEffect(() => {
    latest.current = dictation;
  });

  useEffect(() => {
    const me = root.current;
    if (!enabled || !me) return;
    owners.push(me);
    let pressedAt: number | null = null;
    let startedByPress = false;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isDictationShortcut(e) || shortcutOwner() !== me) return;
      e.preventDefault();
      if (e.repeat) return;
      pressedAt = Date.now();
      startedByPress = latest.current.phase.kind === "idle";
      latest.current.toggle();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (pressedAt === null) return;
      if (
        ![
          "KeyD",
          "MetaLeft",
          "MetaRight",
          "ControlLeft",
          "ControlRight",
          "ShiftLeft",
          "ShiftRight",
        ].includes(e.code)
      ) {
        return;
      }
      const held = Date.now() - pressedAt;
      pressedAt = null;
      if (startedByPress && held >= HOLD_THRESHOLD_MS) void latest.current.stop();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      const index = owners.lastIndexOf(me);
      if (index >= 0) owners.splice(index, 1);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [enabled, root]);
}
