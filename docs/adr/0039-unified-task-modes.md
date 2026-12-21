# 0039 — One Agent mode that delegates when it helps; runs belong to the task that started them

**Status:** accepted (2026-12-21) · touches 0001 (workflow pipelines), 0023 (backlog runner)

## Context

New Task offered three modes: **Single agent**, **Orchestrator** and
**Factory**. Single and Orchestrator differed only in whether the agent had the
delegation tools, and users had to decide that before reading the problem.
Picking Orchestrator also pushed the agent toward delegating work it could do
itself, and picking Single meant a task that turned out to split had to be
restarted.

Runs an agent started were also detached from it. A `spawn_workflow` run with
`pull_request: true` became a Factory task with no parent: its outcome never
reached the conversation that asked for it, and its stages were visible only in
that task. Once any pipeline ended, the only way to correct its result was to
reach into the last stage's session, or start another run, which reran the
pipeline and could open a second pull request.

## Decisions

**1. Agent and Factory are the only New Task modes.** An Agent task is tagged
`lead`. The daemon gives a `lead` task the orchestrator bridge (delegation
tools) and the orchestrator system prompt, which tells it to do the work itself
by default and delegate only when it clearly helps. The legacy tag
`orchestrator-chat` keeps the same meaning, so old tasks resume unchanged, and
untagged old tasks stay single agents. The remembered Worktree toggle still
applies; it is never turned on by default.

**2. A lead in its own worktree works alone.** Children of a lead run in the
project folder, not in the lead's checkout, so a `lead` task with a worktree
gets the single-agent bridge. Supporting delegation from a worktree means
children borrowing the lead's checkout, which touches every direct use of
`task.worktree`; it is left for a later record. Advised tasks keep working
alone too: an advisor and delegation stay exclusive.

**3. A run belongs to the task that started it.** A Factory task from
`spawn_workflow` keeps `parent_task_id` = the originating task, from the queue
through delivery. The Factory still owns its lifecycle: queue position, limits,
checkout lease, pull request and backlog tracking are unchanged. The parent's
inbox gets one result: for a local workflow when it finishes, for a delivering
Factory run once the pull request opened or failed to. Archiving the parent
does not archive its Factory tasks, and `cleanup_agents` never deletes them.

**4. The conversation shows its runs inline.** A task's chat lists its live or
ended child runs (workflow children and Factory tasks) with their stage trail,
Factory status, pause/resume controls and the answer form for a stage question.
The Pipeline view stays the detailed view.

**5. Writing into an ended run starts a follow-up session on that task.** When
a task with a workflow run and no session of its own gets a prompt (desktop
composer, PR feedback, diff notes, or `message_agent` from the parent), the
daemon starts an ACP session on the task itself, in the run's checkout. The
first prompt carries a hidden preface: the workflow name, whether it finished,
its report, its branch, and its pull request with the instruction not to open
another one or rerun the workflow. The Factory is not involved, so nothing is
re-queued or re-delivered. A follow-up is refused while the run is active (the
person answers barriers instead) or while the Factory is still delivering.

## Invariants

- A follow-up never re-enters the runner: no new queue entry, no second
  delivery, no second pull request. Tests:
  `runner::follow_up::a_delivered_factory_run_reports_to_its_conversation_and_takes_follow_ups_after_restart`
  and `…a_local_workflow_from_a_conversation_continues_without_a_pull_request`.
- The follow-up preface is sent only on a fresh session start, never on resume,
  so a restart does not repeat it.
- After a checkout-located Factory run is delivered, the lease give-back has
  returned the project folder to its original branch. The preface names the
  task branch and tells the agent to ask before switching; it must never switch
  a busy checkout on its own.
- `workflow_create` must not overwrite a preset `parent_task_id` with `None`;
  a queued Factory task would lose its originating task.
- Do not flip lead tasks to worktrees by default: a lead in a worktree loses its
  delegation tools (decision 2).
