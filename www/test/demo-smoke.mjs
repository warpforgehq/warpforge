/**
 * Guards the landing page's demo against silent rot.
 *
 * The demo runs on the app's demo mode, which was built for local UI review
 * and is generous about what it doesn't know: `demoRequest` answers an
 * unrecognised RPC with `{}`. That keeps it from throwing, and it is also how
 * this could quietly stop working — a refactor teaches `TaskDetail` a new
 * call, the site still builds, and the front page ships an empty pane.
 *
 * A build alone cannot catch that. So this loads the built page like a visitor
 * and insists every scene actually played: its conversation arrives, its diffs
 * and checks fill in, and the console stays clean throughout.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

import { chromium } from "playwright";

const DIST = resolve(import.meta.dirname, "../dist");
const PAGE = "/embed/app-demo/";
/** Long enough for any scene's run to finish. */
const RUN_MS = 60_000;

const TYPES = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const server = createServer(async (req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
  const file = path.endsWith("/") ? join(DIST, path, "index.html") : join(DIST, path);
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});

await new Promise((ok) => server.listen(0, ok));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const noise = [];
page.on("console", (m) => m.type() === "error" && noise.push(m.text()));
page.on("pageerror", (e) => noise.push(`uncaught: ${e}`));

await page.goto(origin + PAGE, { waitUntil: "networkidle" });

const failures = [];
const must = async (what, check) => {
  try {
    await check();
  } catch (error) {
    failures.push(`${what}: ${error.message.split("\n")[0]}`);
  }
};

// The shell mounted at all — everything below is meaningless otherwise.
await must("the task detail renders", () =>
  page.getByText("Conversation").first().waitFor({ timeout: 15_000 }),
);

// Factory is the scene the page opens on.
await must("factory's browser check fails first", () =>
  page.getByText("Verification failed").first().waitFor({ timeout: RUN_MS }),
);
await must("factory's second browser check passes", () =>
  page.getByText("Verification passed").first().waitFor({ timeout: RUN_MS }),
);
await must("factory reaches review round 1", () =>
  page.getByText("Reviewing · round 1/3").first().waitFor({ timeout: RUN_MS }),
);
await must("factory opens the draft PR", () =>
  page.getByText("PR #41").first().waitFor({ timeout: RUN_MS }),
);

// The other scenes, picked the way the landing page picks them: the frame's
// fragment. Each has to reach the state only its events and RPCs produce.
await page.evaluate(() => (window.location.hash = "orchestrate"));
// The run reaches the end: the lead delegates, and the diff fills up. The
// file count is the load-bearing one — it only moves if `diff.get` is still
// being served and the app is still invalidating it on every file edit.
await must("the lead delegates to a sub-agent", () =>
  page.getByText(/Delegating/).first().waitFor({ timeout: RUN_MS }),
);
await must("the lead's workflow runs as a sub-task", () =>
  page.getByText("reviewer (codex): changes requested").first().waitFor({ timeout: RUN_MS }),
);
await must("the diff fills to 5 files", () =>
  page.getByText("5 files").first().waitFor({ timeout: RUN_MS }),
);
// The rail is counting against the same five files. Not `5/5`: the app only
// auto-stages while nothing is staged yet, so files that appear later in a run
// stay unchecked — real behaviour, and the demo inherits it.
await must("the changes rail counts them", () =>
  page.getByText(/\/5 files/).first().waitFor({ timeout: RUN_MS }),
);

await page.evaluate(() => (window.location.hash = "pulls"));
await must("the PR feedback reaches the task", () =>
  page.getByText("PR #12: 1 check failed · 1 new comment").first().waitFor({ timeout: RUN_MS }),
);
await must("the agent's fix turns the PR green", () =>
  page.getByText(/checks are green/).first().waitFor({ timeout: RUN_MS }),
);
await must("the PR review groups its files", () =>
  page.getByText("Migrations", { exact: true }).first().waitFor({ timeout: RUN_MS }),
);
await must("the PR review shows the failing check", () =>
  page.getByText("ci / test").first().waitFor({ timeout: RUN_MS }),
);

await page.evaluate(() => (window.location.hash = "smiths"));
await must("the channel shows the request", () =>
  page.getByText("invoices need a CSV export").first().waitFor({ timeout: RUN_MS }),
);
await must("a Smith takes the work", () =>
  page.getByText(/Taking it/).first().waitFor({ timeout: RUN_MS }),
);
await must("the work session runs as that Smith", () =>
  page.getByText(/CSV export is in/).first().waitFor({ timeout: RUN_MS }),
);

// The landing page itself: the frame loads, and its buttons reach the player.
await page.goto(`${origin}/`, { waitUntil: "load" });
await must("the page's Pause button follows the player", async () => {
  // The frame loads once the app is on screen.
  await page.locator("#demo-app").scrollIntoViewIfNeeded();
  await page
    .frameLocator("#demo-app iframe")
    .getByText("Conversation")
    .first()
    .waitFor({ timeout: RUN_MS });
  await page.getByRole("button", { name: "Pause" }).click({ timeout: RUN_MS });
  await page.getByRole("button", { name: "Play", exact: true }).waitFor({ timeout: 5_000 });
});

await browser.close();
server.close();

if (noise.length > 0) failures.push(`console errors: ${noise.slice(0, 5).join(" | ")}`);

if (failures.length > 0) {
  console.error("Landing demo is broken:\n  - " + failures.join("\n  - "));
  process.exit(1);
}
console.log("Landing demo smoke: every scene plays through, console clean.");
