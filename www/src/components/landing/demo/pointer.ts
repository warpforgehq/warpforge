const TRAVEL_MS = 650;
const ARROW =
  '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M4 2.5 17.5 12l-6.2 1-3.2 5.6z" fill="#fff" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/></svg>';

let arrow: HTMLElement | null = null;
let hide: ReturnType<typeof setTimeout>;

function arrowElement(): HTMLElement {
  if (arrow?.isConnected) return arrow;
  arrow = document.createElement("div");
  arrow.setAttribute("aria-hidden", "true");
  arrow.style.cssText = `position:fixed;left:0;top:0;z-index:9999;pointer-events:none;opacity:0;transform:translate(60vw,80vh);transition:transform ${TRAVEL_MS}ms cubic-bezier(.3,0,.1,1),opacity .2s`;
  arrow.innerHTML = ARROW;
  document.body.append(arrow);
  return arrow;
}

/**
 * Move a visible pointer to an element and press it, so the visitor sees
 * which control changed the screen.
 * @param selector The control; nothing happens when it is not on screen.
 * @returns Cancels the press; true when it had not landed yet.
 */
export function pressWithPointer(selector: string): () => boolean {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) return () => false;
  const el = arrowElement();
  const box = target.getBoundingClientRect();
  clearTimeout(hide);
  el.getBoundingClientRect();
  el.style.opacity = "1";
  el.style.transform = `translate(${box.left + Math.min(box.width / 2, 90)}px,${box.top + box.height / 2}px)`;
  let landed = false;
  const press = setTimeout(() => {
    landed = true;
    const mouse = { bubbles: true, button: 0, cancelable: true };
    // Radix tabs select on mousedown; buttons and rows act on click.
    target.dispatchEvent(new MouseEvent("mousedown", mouse));
    target.dispatchEvent(new MouseEvent("mouseup", mouse));
    target.click();
    hide = setTimeout(() => (el.style.opacity = "0"), 900);
  }, TRAVEL_MS + 120);
  return () => {
    clearTimeout(press);
    el.style.opacity = "0";
    return !landed;
  };
}
