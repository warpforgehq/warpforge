function scrollParent(el: Element): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    const scrolls = /auto|scroll/;
    if (
      (scrolls.test(overflowY) && node.scrollHeight > node.clientHeight) ||
      (scrolls.test(overflowX) && node.scrollWidth > node.clientWidth)
    )
      return node;
  }
  return null;
}

/** How far to scroll so `start..end` sits in `from..to`, as `scrollIntoView` aligns it. */
function shift(
  align: ScrollLogicalPosition,
  start: number,
  end: number,
  from: number,
  to: number,
): number {
  if (align === "start") return start - from;
  if (align === "end") return end - to;
  if (align === "center") return (start + end - from - to) / 2;
  if (start < from) return start - from;
  return end > to ? Math.min(end - to, start - from) : 0;
}

/**
 * Keep the app's focus and scrolling inside the demo's frame. Both reach the
 * page around a same-origin frame: an autofocused field scrolls the landing
 * page to itself and takes the keyboard from it.
 */
export function containFrame() {
  if (window.parent === window) return;
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (options) {
    if (document.hasFocus()) focus.call(this, { ...options, preventScroll: true });
  };
  Element.prototype.scrollIntoView = function (options) {
    const given = typeof options === "object" ? options : {};
    const block = given.block ?? (options === false ? "end" : "start");
    const inline = given.inline ?? "nearest";
    for (let box = scrollParent(this); box; box = scrollParent(box)) {
      const own = this.getBoundingClientRect();
      const view = box.getBoundingClientRect();
      box.scrollTop += shift(block, own.top, own.bottom, view.top, view.bottom);
      box.scrollLeft += shift(inline, own.left, own.right, view.left, view.right);
    }
  };
}
