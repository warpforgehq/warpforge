# 0042 — Every Agent conversation can ask an advisor, and only when the person wants one

**Status:** accepted (2026-12-23) · amends 0022 (advisor mode), 0039 decision 2, 0041

## Context

An advisor (0022) had to be picked in New Task, before anyone knew whether a
second opinion would be worth it, and picking one took the delegation tools
away. The agent was then told to consult at fixed moments, which spent another
agent's quota on tasks where nobody wanted that.

## Decisions

**1. Consultation is a tool of the conversation, not a kind of task.**
`ask_advisor` is served next to the delegation tools in every `lead` and
`orchestrator-chat` session, in the project folder or a worktree, and in chats
without a project. New Task has no advisor choice. The backend of 0022 is
unchanged: one hidden read-only advisor in use per conversation, its digest,
three questions per turn, the deadline and the quota gate.

**2. The person asks; the agent does not volunteer.** The tool description
says when to call it, plus one routing line in the orchestrator prompt. There
is no checkpoint and no skill to install. The first question creates the
advisor record (`TaskAdvisor.on_request`), so an ordinary task has none.

**3. The default spends nothing on another provider.** The first question
goes to the conversation's own agent, model and account. Another agent or
model is asked only when the call names it. The daemon checks the name against
the enabled agents and that agent's known models, and refuses instead of
falling back.

**4. A new model resumes the advisor; a new agent replaces it.** A session
can continue on another model and keep its memory, but not on another harness.
The replacement starts with the full brief (`digest` counts from this
advisor's own last answer). The old hidden task stays, stopped, because chat
blocks link to it; it is deleted with the conversation.

**5. Saved advised tasks keep their terms.** A record without `on_request` was
picked at creation: the task stays in `advised` mode, gets 0022's opening
instruction on a fresh start, and keeps its agent and model. `task.create`
still accepts `advisor`, which only presets the choice.

## Rejected alternatives

- **A skill or slash command.** It would have to be installed or remembered;
  plain language is the interface.
- **Defaulting to a different agent.** A different model family gives a better
  second opinion, but it would bill an account nobody chose.
- **`spawn_agent` for advice.** A sub-agent can write, starts without the
  conversation's context, and answers through the inbox.

## Invariants

1. **Only `BridgeMode::may_consult` sessions ask, and the daemon checks it
   too.** Sub-agents, stages, keepers, Smith threads and advisors cannot, so
   consultation never recurses.
2. **An advisor is not one of its lead's agents.** `orchestrator.listAgents`
   leaves it out, or `cleanup_agents` would delete it, and `message_agent`
   refuses it.
3. **Setting an advisor never changes a lead's tools.** The record appears
   mid-conversation; reading it as "advised" would drop delegation on resume.
4. **An advisor's `worktree: None` does not mean the project folder.** Ask
   `works_in_project_folder`, or an advisor in a worktree blocks the Factory
   and branch switches.
5. **Only the advisor in use may answer** (`current_advisor_executor`). A
   replaced one can still report a late event.

Tests: `daemon::tests::advisor`, `runner::borrowed_worktree`.
