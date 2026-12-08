# 0038 — External MCP is an owner-only adapter over Factory, not a second runner

**Status:** accepted (2026-12-08) · touches 0001 (workflow pipelines), 0019 (quota gate)

`warpforge daemon --external-mcp <config>` serves MCP over HTTP on loopback, for one OAuth owner, one repository, one project and one base branch. Usage is in [`docs/external-mcp.md`](../external-mcp.md).

## Decisions

- Every tool maps to a command the desktop app already uses: the Factory queue, workflow barriers, permission answers, session messages and the Backlog. The adapter owns only the link between an external operation key and a task.
- Rejected: a separate external verification and delivery path. It duplicated Factory and had to be kept in step with it.
- Rejected: exposing single agent sessions without a workflow. They have no queue limits, worktree or delivery, so it would be a second runner.
- Delivery records a digest of the reviewed worktree at approval and compares it again before staging.

## Invariants

- Off unless `--external-mcp` is given, and only for an externally started daemon (`src/main.rs`).
- The listener binds to loopback. Reaching it from outside is the job of a tunnel.
- A write tool needs both the read and the run scope (`src/external_mcp/catalog.rs`).
- There is no remote "always allow", and a request that cannot be shown whole is deny-only (`src/daemon/actor/runner/external_session.rs`).
- Text written by agents is redacted before it leaves the machine (`src/external_mcp/redact.rs`). This is pattern matching, not a guarantee.

## Not covered

- Worktrees are not a security boundary. Agents run with the owner's git credentials.
- Branch protection on the base branch is not checked.
- The review reads the working-copy diff, so commits an agent made itself are delivered without being in that diff. Desktop Factory delivery behaves the same way.
