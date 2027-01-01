/**
 * The dune at the top of the page and, by night, at the bottom. Both views
 * draw one heightfield, so what a visitor digs by day is still there at night.
 * The simulation is `www/dune/src/dune.blood`; without it the posters stay.
 */
import wasmUrl from "./dune.wasm?url";

interface Dune {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (bytes: number, align: number) => number;
  dune_init: (h: number, hLen: number, rest: number, restLen: number) => void;
  dune_step: (h: number, hLen: number, rest: number, restLen: number, wind: number) => void;
  dune_push: (h: number, hLen: number, cell: number, radius: number, depth: number) => void;
  dune_light: (h: number, hLen: number, lit: number, litLen: number) => void;
  // prettier-ignore
  dune_draw: (h: number, hLen: number, lit: number, litLen: number, px: number, pxLen: number, hit: number, hitLen: number, w: number, rows: number, frame: number, drift: number, night: number) => void;
}

interface View {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  night: boolean;
  seen: boolean;
  /** How far the picture has dissolved into large tiles, 0 to 1. */
  coarse: () => number;
  /** Side of one drawn pixel, in CSS pixels. */
  cell: number;
}

const CELLS = 520 * 320;
const MAX_PIXELS = 640 * 480;
const NO_SAND = 0xffffffff;
const FRAME_MS = 32;
/** Frames the sand keeps sliding and the wind keeps restoring after a dig. */
const SETTLE_FRAMES = 900;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** Load the simulation and run both views until the page goes away. */
export async function startDune() {
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const response = await fetch(wasmUrl);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
  const wasm = instance.exports as unknown as Dune;
  wasm.__wasm_call_ctors?.();
  const alloc = (bytes: number) => wasm.blood_alloc(bytes, 16) >>> 0;
  const height = alloc(CELLS * 4);
  const rest = alloc(CELLS * 4);
  const lit = alloc(CELLS * 4);
  const pixels = alloc(MAX_PIXELS * 4);
  const hits = alloc(MAX_PIXELS * 4);
  wasm.dune_init(height, CELLS, rest, CELLS);
  for (let i = 0; i < 20; i++) wasm.dune_step(height, CELLS, rest, CELLS, 0);
  wasm.dune_light(height, CELLS, lit, CELLS);

  const stage = document.querySelector<HTMLElement>("[data-stage]")!;
  const views = [...document.querySelectorAll<HTMLElement>("[data-dune]")].map((root): View => {
    const night = root.dataset.dune === "night";
    return {
      canvas: root.querySelector("canvas")!,
      cell: 4,
      coarse: night
        ? () => 1 - clamp((innerHeight - root.getBoundingClientRect().top) / (root.offsetHeight * 0.85))
        : () => clamp(scrollY / Math.max(1, stage.offsetHeight - innerHeight)),
      night,
      root,
      seen: false,
    };
  });

  let settling = 0;
  let frame = 0;
  /** The view `hits` currently describes. */
  let drawn: View | null = null;

  const draw = (view: View, now: number) => {
    const { root, canvas, night } = view;
    const progress = calm ? 0 : view.coarse();
    const k = clamp(progress / 0.65);
    const fine = Math.max(3, root.clientWidth / 420, root.clientHeight / 400);
    const large = Math.max(28, root.clientWidth / 40);
    const cell = (view.cell = Math.round(fine + (large - fine) * k * k));
    const w = Math.ceil(root.clientWidth / cell);
    const rows = Math.ceil(root.clientHeight / cell);
    const count = w * rows;
    if (count === 0 || count > MAX_PIXELS) return;
    if (canvas.width !== w || canvas.height !== rows) {
      canvas.width = w;
      canvas.height = rows;
    }
    canvas.style.width = `${w * cell}px`;
    canvas.style.height = `${rows * cell}px`;
    root.style.setProperty("--cell", `${cell}px`);
    root.style.setProperty("--grid", String(Math.min(1, k * 1.6)));
    root.style.setProperty("--veil", String(night ? 1 : 1 - k * 0.75));
    root.style.setProperty("--copy", String(night ? 1 : 1 - clamp(progress * 3)));
    root.classList.toggle("dissolved", !night && progress > 0.34);
    // prettier-ignore
    wasm.dune_draw(height, CELLS, lit, CELLS, pixels, count * 4, hits, count, w, rows, calm ? 1 : frame % 4096, calm ? 0 : now * 0.00006, Number(night));
    drawn = view;
    const image = new Uint8ClampedArray(wasm.memory.buffer, pixels, count * 4).slice();
    canvas.getContext("2d")!.putImageData(new ImageData(image, w, rows), 0, 0);
  };

  let last = -Infinity;
  let stale = true;
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    const shown = views.filter((view) => view.seen);
    if (shown.length === 0 || now - last < FRAME_MS || (calm && !stale && settling === 0)) return;
    last = now;
    stale = false;
    frame++;
    if (settling > 0) {
      for (let i = 0; i < 3; i++) wasm.dune_step(height, CELLS, rest, CELLS, 0.0015);
      wasm.dune_light(height, CELLS, lit, CELLS);
      settling--;
    }
    for (const view of shown) draw(view, now);
  };

  const dig = (view: View, event: PointerEvent, radius: number, depth: number) => {
    const box = view.canvas.getBoundingClientRect();
    const x = Math.floor((event.clientX - box.left) / view.cell);
    const y = Math.floor((event.clientY - box.top) / view.cell);
    const { width, height: rows } = view.canvas;
    if (x < 0 || y < 0 || x >= width || y >= rows) return;
    if (drawn !== view) draw(view, last);
    const sand = new Uint32Array(wasm.memory.buffer, hits, width * rows)[y * width + x];
    if (sand === NO_SAND || sand === undefined) return;
    wasm.dune_push(height, CELLS, sand, radius, depth);
    settling = SETTLE_FRAMES;
  };

  for (const view of views) {
    view.canvas.addEventListener("pointermove", (event) => dig(view, event, 5, event.buttons ? 1.4 : 0.45));
    view.canvas.addEventListener("pointerdown", (event) => dig(view, event, 9, 5));
    new IntersectionObserver(([entry]) => {
      view.seen = entry.isIntersecting;
      stale = true;
    }).observe(view.root);
  }
  addEventListener("resize", () => (stale = true));
  requestAnimationFrame(loop);
}
