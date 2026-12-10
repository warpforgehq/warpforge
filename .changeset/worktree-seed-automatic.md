---
"warpforge": patch
---

New task worktrees start with your installed dependencies and build caches instead of from scratch. Warpforge finds folders like `node_modules` and `target` in your project and clones them into each worktree in seconds, using almost no extra disk, so agents skip most of the fresh install and rebuild. The project's Config page shows which folders it picked under **Worktree → Seed**, where you can trim the list, add your own, or turn it off. When your project has git-ignored `.env` files that worktrees would miss, the same section names them and **Add to Copy** brings them along in one click. For JavaScript projects it also suggests the install command that keeps seeded dependencies in step with your lockfile, and **Use as Setup** fills it in. Cloning works on APFS, the macOS default; elsewhere the folders are skipped, never copied in full.
