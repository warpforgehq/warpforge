---
"warpforge": minor
---

Let an agent bring in help without leaving its worktree. Turn on **Worktree** in New Task, and any agents or workflows it starts work in that same worktree, uncommitted changes included, while your project folder stays untouched. Clearing up finished helpers never removes the worktree, and you can't merge or remove it while one of them is still working. Workflows that open a draft pull request still get their own checkout.
