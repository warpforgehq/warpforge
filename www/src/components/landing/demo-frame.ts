const SRC = "/embed/app-demo/";
/** The narrowest the app is laid out at, and the shape of its window. */
const MIN_WIDTH = 1200;
const RATIO = 860 / 1440;
/** On a phone the app keeps a readable size and the visitor swipes across it. */
const PHONE = matchMedia("(max-width: 820px)");
const PHONE_SCALE = 0.62;
/** Where the conversation starts, past the app's sidebar. */
const PHONE_START = 382;

/**
 * Wire the demo's tabs, controls and frame.
 * @param root The `[data-demo]` element.
 */
export function mountDemo(root: HTMLElement) {
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const app = find(".app");
  const sheet = find(".sheet");
  const frame = find<HTMLIFrameElement>("iframe");
  const track = find(".track");
  const toggle = find("[data-toggle]");
  const tabs = [...root.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  let scene = tabs[0].dataset.scene;

  new IntersectionObserver(
    ([entry], observer) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      frame.src = `${SRC}#${scene}`;
    },
    { threshold: 0.2 },
  ).observe(app);

  const pick = (index: number) => {
    scene = tabs[index].dataset.scene;
    tabs.forEach((tab, at) => {
      tab.setAttribute("aria-selected", String(at === index));
      tab.tabIndex = at === index ? 0 : -1;
      (track.children[at] as HTMLElement).inert = at !== index;
    });
    app.setAttribute("aria-labelledby", tabs[index].id);
    track.style.transform = `translateX(${-100 * index}%)`;
    // Changing only the fragment keeps the app loaded; `replace` keeps it out of the history.
    if (frame.src) frame.contentWindow?.location.replace(`${SRC}#${scene}`);
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => pick(index));
    tab.addEventListener("keydown", (event) => {
      const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!by) return;
      const next = (index + by + tabs.length) % tabs.length;
      pick(next);
      tabs[next].focus();
    });
  });

  let playing = true;
  /** The player reports in once it has loaded; until then it cannot hear a click. */
  let ready = false;
  const show = (on: boolean) => {
    playing = on;
    toggle.textContent = on ? "Pause" : "Play";
  };
  const send = (action: "pause" | "play" | "replay") =>
    frame.contentWindow?.postMessage({ action, type: "wf-demo" }, location.origin);
  toggle.addEventListener("click", () => {
    if (ready) send(playing ? "pause" : "play");
    else show(!playing);
  });
  find("[data-replay]").addEventListener("click", () => send("replay"));
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.data?.type !== "wf-demo") return;
    const pausedEarly = !ready && !playing;
    ready = true;
    if (pausedEarly) send("pause");
    else show(Boolean(event.data.playing));
  });

  let phone: boolean | null = null;
  const fit = () => {
    const room = app.clientWidth;
    const width = PHONE.matches ? MIN_WIDTH : Math.max(room, MIN_WIDTH);
    const scale = PHONE.matches ? PHONE_SCALE : room / width;
    const height = Math.round(width * RATIO);
    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    frame.style.transform = scale === 1 ? "none" : `scale(${scale})`;
    sheet.style.width = `${width * scale}px`;
    sheet.style.height = `${height * scale}px`;
    if (PHONE.matches !== phone) {
      phone = PHONE.matches;
      app.scrollLeft = phone ? PHONE_START * PHONE_SCALE : 0;
    }
  };
  new ResizeObserver(() => requestAnimationFrame(fit)).observe(app);
  fit();

  const use = (on: boolean) => {
    app.classList.toggle("on", on);
    frame.inert = !on;
  };
  find(".use").addEventListener("click", () => {
    use(true);
    frame.contentWindow?.focus();
  });
  app.addEventListener("mouseleave", () => use(false));
}
