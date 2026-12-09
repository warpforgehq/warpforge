# Warpforge MCP Bridge

A small TypeScript MCP server for connecting an authenticated MCP client to one
registered Warpforge project. It uses the official Warpforge release and its
local WebSocket JSON-RPC daemon API; it does not patch Warpforge or run a second
scheduler, agent runner, or task database.

The bridge exposes the project’s Factory tasks, selected Backlog actions, and
workflow controls over MCP Streamable HTTP. It queues tasks and session
messages; it does not create Draft PRs or interrupt a running session. OAuth
protects the HTTP endpoint;
the bridge itself listens on loopback and reads the daemon endpoint and token
from Warpforge’s standard endpoint file.

## Requirements

- macOS 13.5 or newer with the official Warpforge desktop/daemon installed and
  running. The bridge targets Warpforge `0.35.3`, daemon protocol `1`.
- Node.js `24.x` and Git.
- Warpforge's signed app supports macOS 11 and newer, but Node.js 24 requires
  macOS 13.5 or newer. This Bridge candidate therefore needs macOS 13.5+.
- Git must be installed. The bridge uses macOS `sandbox-exec` for Git
  verification during task creation, so Windows, Linux and macOS versions
  without that utility are unsupported. Warpforge lists macOS Apple Silicon
  and Intel as validated desktop targets; Windows and Linux remain unvalidated
  previews.

Warpforge’s [architecture](https://warpforge.app/reference/architecture/)
describes the local daemon and its WebSocket API. The MCP tools available inside
Warpforge are documented in the [official tool reference](https://warpforge.app/reference/mcp-tools/).

## Install and run

```sh
npm ci --ignore-scripts
npm run build
cp config.example.json config.local.json
# Edit config.local.json for your OAuth issuer, owner, project and repository.
node dist/main.js config.local.json --check
node dist/main.js config.local.json
```

The listener binds to `127.0.0.1`. If an MCP client connects through an HTTPS
reverse proxy, configure `resource` to the public `/mcp` URL and configure the
proxy and OAuth provider to match. The bridge does not install or manage a
tunnel, reverse proxy, launch service, or identity provider.

`--check` validates the configuration, connects to the daemon, and confirms the
registered project resolves to the configured checkout. An unresolved path or
a path mismatch fails the check. It does not start the HTTP server.

## Configure

Start with [`config.example.json`](config.example.json). Set the resource,
issuer, JWKS URL, OAuth client ID, owner subject, audience and scopes for your
identity provider. Then set the registered Warpforge project name and absolute
checkout path, GitHub `owner/repository`, origin default branch, and the
workflow IDs this bridge may start. The `workflows` list is an allowlist; use
IDs returned by Warpforge for this project. A task request that includes the
obsolete `authorize_draft` field is explicitly refused.

The state file defaults to `~/.warpforge-mcp-bridge/state.json`; the daemon
endpoint defaults to `~/.warpforge/daemon.json`. An exclusive process lock
prevents two bridge processes from using the same state file. A crashed
process's lock becomes recoverable after the stale-lock window. The state file
uses journal schema 2 and records operation keys and which tasks this bridge
may control. The bridge rejects legacy journals at startup. Preserve the
original journal with its schema version and entries intact. Inspect earlier
tasks and reconcile pending operation tags in Warpforge. Keep the bridge
stopped if you cannot establish whether a pending create succeeded.

For new tasks, configure a separate, unused `state_file`. The new journal starts
without ownership of any earlier tasks. Keep pending creates in the legacy
journal and never retry them through the new bridge.

## Two-agent workflow example

The official-daemon test harness installs and runs a two-agent Codex/Claude
workflow with the same format as this example. Set `codex` and `claude` as the
enabled Warpforge agents, save this as
`.warpforge/workflows/bridge-review.yaml`, and add `bridge-review` to the
bridge's `workflows` allowlist:

```yaml
version: 1
name: Codex implementation and Claude review
implement:
  agent: codex
  prompt: "Implement: {{task_prompt}}"
review:
  max_rounds: 3
  on_limit: ask
  reviewers:
    - agent: claude
      prompt: "Review: {{task_prompt}}"
```

The bridge checks that the workflow's implement and review agents match the
`implementer` and `reviewer` in each task request. The workflow can still run
more than one review round and can pause for an owner decision at its limit.
Release-backed verification requires the official binary and fixtures
described under Checks.

## Security and integrity

- OAuth access tokens must be RS256 JWTs with the configured issuer, subject,
  audience, client (`azp`) and expiry. Read tools require the read scope; write
  tools require both configured scopes.
- The bridge accepts only loopback daemon endpoints and calls an explicit
  allowlist of daemon methods. That daemon token has broad authority inside
  Warpforge; it is never sent to the MCP client.
- The bridge is configured for one project. It resolves both the configured
  checkout and the daemon's registered path, checks their canonical paths at
  each tool call and again after every daemon reconnect, and keeps only that
  project's tasks in its in-memory cache. Controls and task output are limited
  to tasks recorded in the bridge state file. `--check` uses the same path
  validation.
- Permission requests can only be denied through the bridge. Warpforge does not
  provide enough information to safely authorize a remote permission request.
- MCP callers send tool arguments to the bridge. The bridge reads this
  project's task snapshots, selected Backlog records and task/session history
  from the local daemon and returns the selected fields to the authenticated
  MCP caller. Task prompts and queued session messages are then passed to
  Warpforge and its configured agents/providers. This bridge does not operate
  an agent account or store transcripts remotely; its persistent local state
  contains operation keys, task IDs and request fingerprints.
- The daemon endpoint token has broad authority inside Warpforge. The bridge
  limits calls with its local method allowlist and project checks, but the
  token is not scoped to the bridge and is not an authorization boundary for
  another local process. Protect the endpoint file and run the bridge only on a
  machine whose local users you trust.
- Returned agent text is bounded and redacted by patterns. Pattern redaction
  is best-effort, not a guarantee. Absolute host paths are hidden. A path
  beneath the task worktree is shown relative to `<worktree>` when it looks
  ordinary, while paths containing private, secret, or credentials components
  are hidden whole; other sensitive path names may still be disclosed. Backlog
  titles and bodies are returned as authored. Warpforge's native
  `session.history` call returns at most 2,000 folded history updates; the
  bridge reads that response into memory before truncating returned text. The
  daemon also sends the full project's task snapshot, and the local
  operation-key state grows with use. Tool fan-out and concurrent HTTP tool
  executions are bounded, but task snapshots and journal size have no bridge
  side size limit.
- `get_quotas` reports the daemon's Codex and Claude account snapshots. These
  are daemon-wide account quotas, not quotas scoped to the configured project
  or bridge owner.
- The bridge withholds remote worktree file names, sizes, contents and diffs.
  Warpforge reports a worktree path but does not attest that it remains under
  the configured project's filesystem boundary. Agent transcripts and
  Backlog contents may still contain sensitive data.
- Use only with agents, their providers, and people who can access the
  configured project that you trust to receive the task prompt, Backlog brief,
  queued messages and the context the native daemon sends to those agents.
  OAuth protects the bridge endpoint; it does not restrict what a trusted
  agent/provider can do with information already sent to it.
- Draft PR delivery and remote interruption are not exposed. Session messages
  are queued for the named running session and may not be read before the
  workflow advances to its next stage. The bridge does not confirm that an
  agent consumed a queued message. A session can finish between the bridge's
  liveness check and the native prompt call, so the owner should re-read task
  state before queueing guidance to a session that is near completion.

## Checks

```sh
npm run typecheck
npm run build
npm test
npm run test:official
```

The mock tests need Node, the installed dependencies, and macOS `sandbox-exec`.
The release-backed acceptance suite starts a disposable Warpforge daemon and
repository using fixtures from the unmodified Warpforge source checkout:

```sh
WARPFORGE_BIN=/path/to/warpforge \
WARPFORGE_FIXTURES=/path/to/warpforge/tests/fixtures \
npm run test:official
```

The official suite checks that the binary and fixture directory are present,
then fails at startup if either is missing; it does not silently skip
acceptance tests. It starts a disposable daemon, project and agents from
unmodified Warpforge release assets. It must not be pointed at a production
daemon or repository.

## License

MIT. See [LICENSE](LICENSE).
