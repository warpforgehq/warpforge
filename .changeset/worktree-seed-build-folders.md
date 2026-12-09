---
"warpforge": minor
---

New task worktrees start warm. List your dependency and build folders under `seed` in the project's `worktree:` config — `node_modules`, `target` and the like — and every new worktree gets them in seconds, cloned copy-on-write so they take almost no extra disk. Agents skip most of the fresh install and rebuild, and a dozen parallel worktrees no longer cost a dozen copies of your build cache. Works on APFS, the macOS default; elsewhere the folders are skipped, never copied in full.
