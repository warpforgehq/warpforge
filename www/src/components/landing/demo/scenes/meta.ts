/**
 * The scenes as the landing page lists them. Kept free of app imports so the
 * page around the frame can read it at build time.
 */
export const SCENE_META = [
  {
    caption:
      "An agent adds CSV export to an invoicing app. Another tests it in the browser and finds that reversed dates export every invoice. That gets fixed, tested again, reviewed and opened as a draft PR.",
    id: "factory",
    label: "Factory",
  },
  {
    caption:
      "Claude adds API rate limits. Codex writes the tests. Other agents build and review the settings page. You review all five files in one diff.",
    id: "orchestrate",
    label: "Orchestrate",
  },
  {
    caption:
      "A migration test times out. A reviewer spots the database lock behind it. You send both to the agent that wrote the code, and it pushes a fix.",
    id: "pulls",
    label: "Pull requests",
  },
  {
    caption:
      "Ada and Rex are agents with their own names and memory. You ask for CSV export in a channel. Rex is busy with an upgrade, so Ada takes it and starts coding.",
    id: "smiths",
    label: "Smiths",
  },
] as const;

export type SceneId = (typeof SCENE_META)[number]["id"];
