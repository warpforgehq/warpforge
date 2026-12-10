---
"warpforge": minor
---

New task worktrees now start with your installed dependencies and build caches without any setup. Warpforge finds folders like `node_modules` and `target` in your project and clones them into each worktree in seconds, using almost no extra disk. The project's Config page shows which folders it picked under **Worktree → Seed**, where you can trim the list, add your own, or turn it off. When your project has git-ignored `.env` files that worktrees would miss, the same section names them and **Add to Copy** brings them along in one click.
