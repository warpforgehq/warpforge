# 0040 — New Task switches the project folder only on an explicit branch pick

**Status:** accepted (2026-12-21) · touches 0023 (backlog runner), 0030 (keepers)

## Context

A task without a worktree works on whatever the project folder has checked
out. After a pull request merged, the folder often still sat on its branch, so
the next task started on finished work: it showed the old pull request, and its
keepers could adopt the branch and read commits that were not its own. New Task
showed the branch but offered no way to change it.

## Decisions

**1. The current branch stays the default.** New Task's **Starting branch**
chip offers the current branch, a new branch from origin, or another local
branch. Only a pick other than the current branch sends `checkout_branch` on
`task.create`; nothing switches the folder otherwise. Worktree and Factory
tasks keep their own base options and are refused a `checkout_branch`.

**2. The switch runs before the task exists.** The dispatcher reserves the
folder on the actor, runs git off the loop, then creates the task with the id
the switch used. A refusal is an RPC error the dialog shows, and the composer
keeps the prompt. The reservation is released after the task is created, in
order with later requests; a cancelled request releases it on drop.

**3. A new branch is the task's own.** It is `warpforge/task/<id>` from
origin's default branch, the same convention as Factory runs in the folder.
The task records that default as `base_branch` and owns the branch for keepers
from creation, so it inherits no pull request and no other task becomes its
heir.

**4. A merged pull request warns but does not block.** `git.branchPull` asks
GitHub through the pull-request watcher's fetcher for the branch New Task would
start on. A merged one shows a warning whose click picks a new branch.

## Invariants

- Never stash, reset or discard. The switch is refused when the folder has
  uncommitted or untracked files, a git operation in progress, a running task
  or active workflow in it, a Factory lease or in-place run, another switch, or
  when it is no longer on the branch New Task showed (`from`).
- An existing branch must be an exact `refs/heads/` ref (`show-ref --verify`)
  and may not start with `-`; revision expressions are not branches.
- While a folder is reserved, nothing begins there: the Factory's checkout
  refusal treats it as in use, prompts to folder tasks are refused, local
  workflows in the folder are refused, and a new folder task's first turn is
  held in `pending_session_starts` until release.
- The fresh path re-checks the folder after the fetch; a folder that moved in
  between is left alone.
