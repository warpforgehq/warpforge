# 0041 — Delegated work borrows its lead's worktree

**Status:** accepted (2026-12-23) · supersedes 0039 decision 2 · touches 0015 (worktree lifecycle), 0030 (keepers)

## Context

A `lead` task in its own worktree had no delegation tools, because sub-agents
and local pipelines always ran in the project folder: they would have missed
the lead's changes and edited a checkout nobody meant to touch. Tasks tagged
`orchestrator-chat`, Smith leads included, kept the tools in a worktree and had
exactly that problem.

Workflow stages already ran in their parent's worktree by recording its path.
Nothing told an owner from such a stage: deleting a stage removed the parent's
checkout, and after a restart the stage was adopted as an owner.

## Decisions

**1. Delegated work runs in the lead's checkout, as it is.** A `spawn_agent`
child, a local `spawn_workflow` run and its stages, follow-ups included, record
the lead's worktree path in `task.worktree`. Every consumer that resolves a
task's directory then finds the right one, and uncommitted changes are simply
there. The daemon takes the path from the lead's own record in `task.create`,
only for the delegation tags, a parent in the same project and a parent whose
session has the delegation tools; a client never names a path.

**2. The owner is read from the path.** A worktree directory is named after the
task it was created for (`worktree_path`, and the legacy `.worktrees/<id>`), so
a task whose id is not that name borrows (`Task::borrows_worktree`). This needs
no migration and also corrects stages stored before this record.

**3. Only the owner merges, removes or restores a worktree.** Deleting a
borrower leaves the checkout; archiving one with removal, or merging it, is
refused. Merge, removal and cleaning of build folders wait while any task in
the worktree is mid-turn. Deleting the owner stops its borrowers first.

**4. A borrower whose worktree is gone is refused.** It keeps the recorded path
at boot, unlike an owner (0015), and no turn starts: falling back to the project
folder would edit a checkout the work was never in.

**5. A local run gets no worktree of its own.** From a lead in a worktree,
`run_location` `auto` and `checkout` mean that worktree and `worktree` is an
error. With `pull_request: true` nothing changes: the Factory picks its own
checkout. The verify stage still refuses any worktree (0024).

**6. The borrowed branch is the lead's.** Keepers run for the owner only, and a
keeper fix waits while a borrower is mid-turn. A borrower shows the lead's pull
request. A borrower's file edits also count on the lead, because bulk cleanup
and expiry keep a worktree only while its owner records changes.

An advisor and delegation were still exclusive here; 0042 lifts that. An
advisor records no worktree, so it is not a borrower.

## Rejected alternatives

- **An owner column on the task.** A second source for what the path already
  says, and rows of existing workflow stages would need a backfill.
- **No recorded path, resolved through the parent (as advisors do, 0022).**
  `worktree: None` means the project folder (0015 invariant 2) for diffs, git
  actions, keepers and the UI; each would need to learn an exception, and a
  missed one edits the wrong checkout.
- **A worktree per child, copied from the lead's.** The results would have to
  be merged back, and every worktree costs a full build.

## Invariants

1. **Never remove, merge or adopt a worktree without checking
   `borrows_worktree`.** A borrower's record looks the same as an owner's.
2. **A worktree directory's name stays its owner's task id.** Ownership is read
   from it.
3. **A borrower never falls back to the project folder.** Not at boot, not on
   resume, not when its lead is deleted.
4. **Delegated tasks never delegate.** Borrowing a lead's worktree does not make
   a task a lead; its tags do.

Tests: `runner::borrowed_worktree`.
