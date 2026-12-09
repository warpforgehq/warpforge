import { describe, expect, it } from "vitest";

import { BAND_HEIGHT, slotStarts, stickyBand } from "./repoBand";
import type { FlatRow, Node } from "./treeUtils";

function band(name: string): FlatRow {
  const node: Node = { children: new Map(), name, repo: { count: 2 } };
  return { depth: 0, fKey: name, key: `f:${name}`, node };
}

function file(path: string): FlatRow {
  const node: Node = { children: new Map(), name: path, path };
  return { depth: 1, key: path, node };
}

const fold: FlatRow = {
  depth: 0,
  fKey: "fold",
  key: "f:fold",
  node: { children: new Map(), clean: true, name: "1 repo without changes" },
};

const rows = [band("api"), file("a.ts"), file("b.ts"), band("infra"), file("c.yaml"), fold];
const starts = slotStarts(rows, 28);

describe("repository bands", () => {
  it("sizes bands taller and spaces every band after the first", () => {
    expect(starts).toEqual([0, 30, 58, 86, 124, 152, 190]);
  });

  it("pins nothing while a band is still in view", () => {
    expect(stickyBand(rows, starts, 0)).toBeNull();
    expect(stickyBand(rows, starts, 94)).toBeNull();
  });

  it("pins the band whose files fill the top of the viewport", () => {
    expect(stickyBand(rows, starts, 40)).toEqual({ index: 0, top: 0 });
    expect(stickyBand(rows, starts, 110)).toEqual({ index: 3, top: 0 });
  });

  it("lets the next band push the pinned one up", () => {
    expect(stickyBand(rows, starts, 70)).toEqual({ index: 0, top: 86 - 70 - BAND_HEIGHT });
  });

  it("pins nothing past the last repository", () => {
    expect(stickyBand(rows, starts, 170)).toBeNull();
  });
});
