---
"warpforge": patch
---

**Merging a task's pull request now closes its backlog item.** The item is marked done and gets a note naming the pull request, so the board reflects shipped work without anyone remembering to close it. This applies to every task linked to a local item, not only Factory runs, and a repeat check never closes the item or adds the note twice.

Items imported from GitHub or Linear keep their tracker's status; merging the pull request with its issue link is what closes them.
