# Connect ChatGPT to Factory

Warpforge can expose its existing Factory queue through a loopback Streamable HTTP MCP endpoint. The adapter authenticates one configured OAuth owner, validates a fixed repository, project, base, workflow and agent pair, and maps create, status and cancellation to native Factory tasks. Native settings, queue limits, worktrees, workflows, review limits and human decisions remain authoritative. Worktrees are repository isolation, not OS-level security boundaries.

The default workflow is `.warpforge/workflows/codex-claude-review.yaml`: Codex implements, Claude reviews, and the native workflow asks a person after its configured review limit. `create_task` can also select other native workflows and agents; see [Choose agents and workflows](#choose-agents-and-workflows). MCP-created tasks default to `deliver: false`. The authenticated configured owner can request native Draft PR delivery by setting `authorize_draft: true`; merging remains a human action.

## Configure

Keep the config directory private (`0700`) and the file private (`0600`). Take the issuer, JWKS URI, API audience, owner subject and client ID from your OAuth provider (the example uses Auth0). Warpforge uses RS256 and checks `iss`, `sub`, `aud`, `azp`, expiry and scopes. The default scopes are `warpforge:read` and `warpforge:run`; the OAuth application must be authorized to request both. No OAuth client secret or tunnel key belongs in this file.

```json
{
  "port": 8787,
  "resource": "https://your-public-resource.example/mcp",
  "issuer": "https://your-auth0-domain.example/",
  "jwks": "https://your-auth0-domain.example/.well-known/jwks.json",
  "owner_subject": "auth0|your-owner-subject",
  "oauth_client_id": "your-oauth-application-client-id",
  "audience": "https://your-oauth-api-audience/",
  "read_scope": "warpforge:read",
  "run_scope": "warpforge:run",
  "repository": "owner/repository",
  "project": "exact-registered-project-name",
  "project_path": "/absolute/canonical/path/to/checkout",
  "base": "main",
  "workflows": ["codex-claude-review", "claude-codex-review", "review-loop"]
}
```

`workflows` is optional and is the list of native workflow ids `create_task` may select; the value above is the default. A config written before it existed keeps working unchanged.

The project must already be registered in Warpforge and its `origin` URL must match the configured GitHub repository. Draft delivery requires the configured owner identity and both configured OAuth scopes. Omitting `authorize_draft` is equivalent to `false`. The request fingerprint remains internal to idempotency and is not an approval requirement.

Start Warpforge against its existing state and configured native agents, with the external MCP config. Do not set `GH_TOKEN`, provider API keys or provider base URL overrides in this process; native agents use their existing subscription sign-ins. The listener binds to loopback only, so reaching it from outside takes an HTTPS tunnel or reverse proxy. `resource` is the public URL the client connects to: its path is `/mcp`, or `/v1/mcp/tunnel_<32-character-id>` for a hosted tunnel that uses that form.

## Connect and check

Before adding the connector, verify protected-resource discovery and the unauthenticated 401 challenge through the public URL. The MCP catalog has eight read-only tools (`health`, `get_quotas`, `list_tasks`, `get_task`, `get_task_output`, `queue_diagnostics`, `list_backlog_tasks`, `get_backlog_task`) and ten write tools (`create_task`, `deliver_task`, `pause_task`, `resume_task`, `cancel_task`, `respond_to_workflow`, `respond_to_permission`, `send_session_message`, `create_backlog_task`, `update_backlog_task`); every write tool requires both scopes.

`get_task` exposes the current native workflow wait reason, pending response type, available options, barrier id and most recent meaningful workflow timeline event. `respond_to_workflow` accepts a task id and current barrier id plus either `action: "reply"` with a message, or `action: "decide"` with a native decision (`extend`, `finish`, or `stop`). The daemon rejects stale barriers and responses for workflows that are not waiting for that action. It retains the configured owner identity, both OAuth scopes, and approved task/repository checks. It does not alter workflow configuration or initiate a response automatically.

To try it, create one disposable task, inspect its redacted status, and cancel it or let the workflow finish. Review the result in native Factory. Draft PR delivery, when explicitly authorized, uses the native Factory delivery path; merging remains a human action.

## Watch and steer a running task

A task's `status: "running"` only says its pipeline has not stopped. These tools say what the agent session behind it is doing, and let the owner answer or redirect it. They read the daemon's own session state and act through the same paths as the desktop app; they add no storage or runner.

### What it is doing

`list_tasks` and `get_task` report `blocked`, with `blocked_reason` naming the native limit a queued task waits for (slots, daily starts, open pull requests, provider quota, disk, checkout or workflow file), and `activity`:

| `activity` | Meaning |
| --- | --- |
| `queued`, `delivering` | native Factory queue state |
| `turn_running` | an agent turn is in progress |
| `waiting_permission` | a stage session is blocked on a permission request |
| `waiting_workflow_response` | the pipeline asks for a reply or decision (`respond_to_workflow`) |
| `turn_idle`, `no_live_session` | no turn is in progress |
| `paused`, `finished`, `unknown` | native pipeline state, or none |

`get_task` adds `sessions`, one per running stage: `session_id`, `stage`, `agent`, `state`, `turn_id`, `queued_messages`, `pending_permissions` and `last_activity` (time, kind and a short summary). `turn_running` means a turn is open, not that it is making progress; compare `last_activity.at` with the current time.

### What it produced

`get_task_output` returns `progress` (the end of each running stage's latest output and its recent tool calls), `reports` (plan, implementer summary, final), `review` (verdict and findings), `changes` (changed files with size, time and line counts) and, for one path from that list passed as `diff_path`, a bounded `diff`. Each section is `available`, `empty` or `unavailable`.

Only changed files of the task's own worktree are described. Ignored files are not listed, and contents of binary files, symlinks and files with credential-like names are never returned. There is no preview or evidence registry to read, so `preview` is always `unavailable`.

Agent-written text is redacted before it leaves the machine: lines that look like they hold a secret are replaced, paths in the worktree are shown relative to it and other host paths are hidden. This is pattern matching, not a guarantee, so treat the output as private to the owner.

### Answer a permission

`respond_to_permission` takes `task_id`, `session_id`, `request_id` and `decision` (`allow` or `deny`) exactly as `get_task` listed them. Only the listed `choices` are accepted, and a request that is no longer pending is refused. Send a decision only when the owner made it for that request.

`allow` is one-time and offered only when the whole request can be shown: a Claude tool prompt, or a single MCP tool call from either agent. Everything else is `deny` only, with `limitation` saying why. That covers Codex command, file, network and permission-profile approvals, anything that widens sandbox or network access or changes the permission mode, and requests whose details were redacted or cut. There is no "always allow". Prompts raised by Warpforge itself, such as browser site access, are answered in the app. Permission requests of sub-agents that a stage session spawns are not listed.

### Send a message

`send_session_message` takes `task_id`, `session_id`, `turn_id` (all from `get_task`) and `mode`:

- `queue` adds `message` as a follow-up, delivered when the running turn ends. The pipeline reads a turn that ends normally as the stage's result, so it may move on before the follow-up is read. A turn blocked on a permission does not end on its own.
- `send_now` is the app's "send all now". It requires `owner_authorized_interrupt: true`, cuts only the running turn, and sends everything the owner has queued (plus `message`, if given) as the next turn of the same session. The task, session and worktree are kept, and the pipeline does not advance on the interrupted turn.

Neither mode answers a pending permission. A stale `turn_id`, a session that is not running a stage of the task, or a task outside the approved repository is refused. At a workflow barrier no stage session is listed: use `respond_to_workflow`.

## Pause and resume

`pause_task` requests the native soft pause for an existing external workflow. The active stage finishes its current turn; the pipeline pauses at the next stage boundary. A workflow already paused, waiting for owner input, finished, or without a pausable native pipeline is refused. Existing external-task authorization is applied, so another project's task or a task not created through this integration reads as not found.

`resume_task` resumes the same native workflow from its checkpoint. It does not create a replacement task and keeps the task id, worktree, completed stages, review history and checkpoint. An optional `note` (at most 16,000 characters) is supplied to the next stage as user guidance. Both lifecycle tools require the existing read and run OAuth scopes.

## Queue diagnostics

`queue_diagnostics` returns `native_status`, the daemon's `runner.status` response for the configured project. Its `hold` and each queued entry's `wait` are native admission decisions, including concurrency slots, open PR limit, daily starts, provider quota, disk space and checkout/workflow errors; `settings` records configured limits and `dispatchedToday` records the native 24-hour count. The adapter does not recompute gate conditions. `paused_workflows_occupying_slots` identifies external tasks whose native scheduler entry remains `running` while the workflow reports the `paused` barrier, including its native pause reason. This can explain why a concurrency slot remains in use.

## Authorize delivery later

`deliver_task` takes a `task_id` and authorizes native Draft PR delivery for a task that was created without `authorize_draft`. A queued or running task is delivered when its pipeline succeeds. A completed task is delivered only when its review approved it with no open findings, the worktree is unchanged since that approval, and the project is under its open pull request limit. A task whose delivery already started or ended is left as it is and its status is returned.

## Backlog

The four backlog tools work on the configured project's native Backlog (whichever storage the daemon is set to) through the daemon's own backlog commands. They never start an agent or queue a Factory task, and they take no project argument: an item id from another project reads as `backlog item not found`.

- `create_backlog_task` takes `title` (required, at most 140 characters, one line), `body` (at most 16,000 characters), `status` (`todo` by default) and `priority` (`none` by default). The title identifies the item for retry protection: repeating the same title and body returns the existing item with `replayed: true`, and the same title with a different body is rejected. Put acceptance criteria and dependencies in the body.
- `list_backlog_tasks` pages items in number order and filters by `status`, `priority` and `search`.
- `get_backlog_task` and `update_backlog_task` take the `item_id` the other tools return. An update changes only the fields it names.

Items are not deleted over MCP.

### Run a Backlog item

`create_task` takes an optional `backlog_item_id` (an `item_id` from the backlog tools). The task is then the native Factory enqueue of that item: same eligibility rules, same brief (`runner.brief`), same task and queue entry as the desktop's "Run in Factory", with the approved workflow, agent pair, worktree location and `authorize_draft` handling unchanged. Omit `title` and `instructions`; both come from the item, and sending them with an item id is rejected. Without `backlog_item_id` the call behaves exactly as before, including for operation keys stored earlier.

The adapter only checks and links; the item's status is moved by the native lifecycle, not by this adapter:

| | `authorize_draft: true` | `authorize_draft: false` (default) |
| --- | --- | --- |
| Queued | item stays `todo`; entry `deliver: true` | item stays `todo`; entry `deliver: false` |
| Dispatched | item `in_progress`, linked to the task | same |
| Success | change committed on the task branch, Draft PR opened, item `waiting`; PR merged: `done`; PR closed unmerged: `todo` | pipeline "completed", nothing committed or pushed, the change waits in the worktree. The item is **not** moved: it stays `in_progress` until a person acts |
| Failed, stopped, nothing changed, delivery failed | item back to `todo` | failed or stopped: item back to `todo` |
| Cancel while queued (`cancel_task`) | task removed, item still `todo` | same |

A request is refused, and nothing is stored, when the item is not in the approved project (it reads as `backlog item not found`), is `done` or `cancelled`, already has a queued, running or delivered Factory task, or is `in_progress` or `waiting`. The last two cover work that already started, an open Draft PR, and the `in_progress` state a no-delivery run leaves behind; set the item back to `todo` with `update_backlog_task` to run it again on purpose. The same operation key replays the same task, and a key cannot be reused for a different item.

## Choose agents and workflows

`create_task` forwards the native Factory parameters. `workflow` is the native template id, `implementer` becomes the task's lead agent, and `model` (optional) its lead model. Nothing is re-implemented: the queue, limits, worktree, stages and review loop are the native Factory's.

A workflow file decides which agent reviews and can pin the agent of any stage, and a pinned stage wins over the lead agent. To keep a request from silently running other agents than it names, `implementer` and `reviewer` are checked against the workflow the daemon loads: the call is refused, and nothing is stored, unless the workflow implements and repairs with `implementer` and reviews with `reviewer`. Reviewer agent and reviewer model are therefore chosen by selecting a workflow, not by a parameter.

| Mode | `workflow` | `implementer` | `reviewer` | Needs |
| --- | --- | --- | --- | --- |
| Codex implements, Claude reviews (unchanged) | `codex-claude-review` | `codex` | `claude` | the existing project file |
| Claude implements, Codex reviews | `claude-codex-review` | `claude` | `codex` | project file below |
| OpenCode with local Ollama, Codex reviews | `opencode-codex-review` | `opencode` | `codex` | project workflow file below and a discovered local model |
| Claude alone | `review-loop` | `claude` | `claude` | built-in |
| Codex alone | `review-loop` | `codex` | `codex` | built-in |

"Alone" means one agent runs every stage on its own subscription, which is useful when the other agent's quota is exhausted (`get_quotas`). It is the native loop with a single provider, so a separate review session still runs; see the limitations below.

Examples of `create_task` arguments (every example also takes `title` and `instructions`, or `backlog_item_id`, and optionally `authorize_draft`):

```json
{"operation_key": "k1", "repository": "owner/repository", "base": "main",
 "workflow": "codex-claude-review", "implementer": "codex", "reviewer": "claude",
 "title": "Fix the login redirect", "instructions": "..."}
```

```json
{"operation_key": "k2", "repository": "owner/repository", "base": "main",
 "workflow": "claude-codex-review", "implementer": "claude", "reviewer": "codex",
 "model": "opus", "title": "Add the settings export", "instructions": "..."}
```

```json
{"operation_key": "k3", "repository": "owner/repository", "base": "main",
 "workflow": "review-loop", "implementer": "claude", "reviewer": "claude",
 "title": "Rename a module", "instructions": "..."}
```

```json
{"operation_key": "k4", "repository": "owner/repository", "base": "main",
 "workflow": "review-loop", "implementer": "codex", "reviewer": "codex",
 "backlog_item_id": "<item_id>", "authorize_draft": true}
```

For OpenCode, copy [`docs/external-mcp-workflows/opencode-codex-review.yaml`](external-mcp-workflows/opencode-codex-review.yaml) to `.warpforge/workflows/opencode-codex-review.yaml` in the approved project and add `opencode-codex-review` to the external MCP `workflows` configuration. It runs OpenCode for implement and fix, Codex for review, and asks at the native two-round review limit. Select a model discovered by the daemon, for example:

```json
{"operation_key": "k5", "repository": "owner/repository", "base": "main",
 "workflow": "opencode-codex-review", "implementer": "opencode", "reviewer": "codex",
 "model": "ollama/qwen4:35b-a3b", "title": "Fix the date parser", "instructions": "..."}
```

`model` is the native lead model: it applies to every stage that runs on the implementer's agent and does not pin its own model. It is checked against the model list the daemon cached for that agent and refused, with the offered models, when it is not there, instead of falling back to the agent's default. An agent with no cached list cannot be checked, so the value is passed through as given. A workflow that pins a model on its implement or fix stage refuses `model`.

`get_task` and `list_tasks` report `workflow`, `agent` and `model` of each task. Idempotency covers the selection: the same `operation_key` with a different workflow, agent or model is refused, and the same request replays the same task. Authentication, scopes, the approved repository and base, worktree isolation and `authorize_draft` are unchanged and independent of the selection.

### Add `claude-codex-review`

Claude-implements/Codex-reviews needs a native workflow file in the approved project. [`docs/external-mcp-workflows/claude-codex-review.yaml`](external-mcp-workflows/claude-codex-review.yaml) is `codex-claude-review` with the two roles swapped. Copy it to `.warpforge/workflows/claude-codex-review.yaml` in the project (a file in the project's working tree). Until it exists, a request for it is refused with `workflow ... does not exist in the approved project`. Other native templates (`plan-review-loop`, or your own files) can be enabled by adding their ids to `workflows`; the checks above apply to them too.

### Limitations of the installed native API

- **No review-less single session.** A Factory workflow always runs `implement` and `review ⇄ fix` (only `plan` and `verify` are optional), and Factory is the only path with an external task identity, queue limits, worktree isolation and draft delivery. The native single-agent session (the New Task dialog without a workflow) has none of these hooks, and an adapter for it would be a second runner, so it is not exposed. One agent can implement and review in the same workflow as shown above.
- **No per-request reviewer, reviewer model or fix agent.** These live in the workflow file. Select a different workflow to change them.
- **No workflow with a `verify` stage.** It needs the desktop app and the project checkout, while external tasks run in a worktree, so the request is refused. Implement/fix stages may use OpenCode through the local Ollama workflow above; reviewers remain Codex or Claude, and workflows with several reviewers are refused.
- **A model cannot be verified for an agent without a cached model list.** The native daemon only knows the list after probing the agent; with none, the model is forwarded unchecked.
