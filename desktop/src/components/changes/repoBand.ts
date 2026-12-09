import { defaultSmithColor, smithColor } from "@/lib/smithColors";

import type { FlatRow, Node } from "./treeUtils";

/** Height of a repository band, and of the "repos without changes" fold. */
export const BAND_HEIGHT = 30;
const BAND_GAP = 8;

/**
 * Whether a node renders as a band: a repository row or the clean-repos fold.
 * @param node A tree node.
 * @returns True for band rows.
 */
export function isBand(node: Node): boolean {
  return Boolean(node.repo || node.clean);
}

/**
 * Space above a band inside its virtual slot; the first band sits flush.
 * @param index The row's index.
 * @param node The row's node.
 * @returns The gap in pixels.
 */
export function bandInset(index: number, node: Node): number {
  return index > 0 && isBand(node) ? BAND_GAP : 0;
}

/**
 * Opaque band fill: the sidebar badge's hue at low alpha over the card.
 * @param name The name the sidebar badge is coloured by.
 * @returns A CSS `background` value.
 */
export function bandBackground(name: string): string {
  const tint = smithColor(defaultSmithColor(name), 0.1);
  return `linear-gradient(${tint}, ${tint}), hsl(var(--card))`;
}

/**
 * Where each row's virtual slot starts, with the list's total height last.
 * @param rows The flattened tree.
 * @param rowHeight Height of a plain row.
 * @returns `rows.length + 1` offsets.
 */
export function slotStarts(rows: FlatRow[], rowHeight: number): number[] {
  const starts = [0];
  rows.forEach((row, i) => {
    const size = isBand(row.node) ? BAND_HEIGHT + bandInset(i, row.node) : rowHeight;
    starts.push(starts[i] + size);
  });
  return starts;
}

/**
 * The repository band to pin above the list: the one whose rows fill the top
 * of the viewport while its own band has scrolled out. The next band pushes it
 * up as it arrives.
 * @param rows The flattened tree.
 * @param starts Slot offsets from `slotStarts`.
 * @param offset The list's scroll offset.
 * @returns The band's row index and its offset from the viewport top, or null.
 */
export function stickyBand(
  rows: FlatRow[],
  starts: number[],
  offset: number,
): { index: number; top: number } | null {
  let index = -1;
  for (let i = 0; i < rows.length && starts[i] < offset; i++) {
    if (rows[i].depth === 0) index = rows[i].node.repo ? i : -1;
  }
  if (index < 0 || starts[index] + bandInset(index, rows[index].node) >= offset) return null;
  const next = rows.findIndex((row, i) => i > index && row.depth === 0);
  const end = next < 0 ? starts[rows.length] : starts[next];
  return { index, top: Math.min(0, end - offset - BAND_HEIGHT) };
}
