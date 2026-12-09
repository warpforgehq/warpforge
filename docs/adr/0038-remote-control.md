# 0038 — Remote control is the orchestrator MCP over HTTP, behind OAuth and an access level

**Status:** proposed (2026-11-30) · backlog #180 · touches 0007 (automations), 0021 (agent browser), 0023 (backlog runner)

## Context

Everything Warpforge does runs on the user's own Mac, and it can be driven only
from that Mac. Users ask for two things the current shape cannot give them:

- **Drive development from a chat assistant.** Plan in ChatGPT or Claude.ai,
  then say "start": the assistant creates tasks, splits them between Codex and
  Claude, watches progress, reads test results, answers approvals, and handles
  the pull request. Without this they write their own orchestrator and adapters.
- **Check and steer from a phone** while away from the desk: status, approvals,
  a reply to a stuck agent.

Most of the surface already exists. `src/mcp` is an MCP server with the whole
orchestration tool set: `create_task`, `spawn_agent`, `spawn_workflow`,
`read_inbox`, `message_agent`, `answer_workflow`, `decide_workflow`,
`runner_enqueue`/`runner_status`, backlog, runtime, logs and memory. It already
runs outside the daemon (`WF_PROJECT` unset falls back to the cwd's project).
Two things keep it local:

- It speaks MCP over **stdio**, so only a process on the same Mac can start it.
- The daemon listens on `127.0.0.1` with the token from `daemon.json`. That
  token grants everything and cannot be revoked or scoped.

## Decisions

**1. The daemon serves the same tool set as a remote MCP endpoint over
Streamable HTTP.** The endpoint is `POST /mcp` on its own listener, separate
from the desktop WebSocket. The stdio server and the HTTP server share one tool
registry and one dispatcher; only the transport differs. This requires the
newer MCP protocol revision, because Streamable HTTP does not exist in
`2024-11-05`. *Rejected:*
- **A separate remote daemon or proxy process.** It duplicates the dispatcher
  and adds a second thing to keep running.
- **Opening the desktop WebSocket to the network.** Its methods are UI-shaped
  rather than task-shaped, and its token cannot be scoped.

**2. The endpoint is off by default and binds `127.0.0.1` even when on.** The
network route to it is a separate choice (decision 6). Turning it on is a
switch in Settings → Remote access. Nothing listens beyond loopback unless the
user sets up a route.

**3. Each remote client gets an orchestrator task as its identity.** Its first
call creates a chat task, "Remote: ChatGPT" or "Remote: Claude", that owns the
inbox. Everything it spawns appears under that task in the tree, exactly as
work spawned from the desktop chat does. The owner sees remote work in the app
and can stop it from there. *Rejected:* a headless identity with no task. Its
work would be invisible, and stop and cleanup would have nothing to hang on.

**4. Authentication is OAuth 2.1 with PKCE and dynamic client registration,
approved on the Mac.**
- The endpoint publishes `/.well-known/oauth-protected-resource` and the
  authorization server metadata. ChatGPT and Claude.ai connectors require
  exactly this.
- The authorize step opens a consent dialog in the desktop app instead of a
  login form. It names the client, the access level (decision 5) and the
  projects (decision 5).
- The Mac's owner approves the grant once, and the client keeps a refresh
  token.
- Grants live in the daemon store. Settings lists them with their last use and
  can revoke any of them.
- CLI clients such as Claude Code or Codex can use a **personal access token**
  instead. It is minted in Settings with the same level and the same projects,
  and shown once.

*Rejected:*
- **Reusing the `daemon.json` token.** It carries full power and can be
  neither revoked nor scoped.
- **No auth behind a private tunnel.** A leaked URL would hand out
  `spawn_agent`, which is remote code execution on the owner's Mac.

**5. Every grant has an access level and a project allowlist.**
- **Read.** Status only: `READ_ONLY_TOOLS`, plus task, inbox, runner and
  backlog listings, plus logs.
- **Supervised.**
  - Can create tasks and spawn agents and workflows, always in worktrees.
  - Can answer stage questions and post to the backlog.
  - Actions that publish or destroy wait for the owner on the Mac: merge,
    push to the default branch, `cleanup_agents`, deleting a task, and a
    `decide_workflow` that skips review. They raise a desktop notification
    and the call returns "awaiting approval".
- **Full.** Everything the desktop orchestrator chat can do.

Calls outside the allowlist fail with a typed error. No call fails silently.

**6. Reaching the endpoint is the user's route at first, and a managed relay
later.**
- **Phase 1.** The user exposes the loopback port: Tailscale Serve for their
  own devices, or Tailscale Funnel or `cloudflared` for a public HTTPS URL,
  which ChatGPT needs. Settings shows the exact command, then checks the route
  by calling `/.well-known/…` through it.
- **Phase 3.** A Warpforge relay hands each Mac a managed tunnel. The Mac dials
  out, so there are no ports and no tunnel setup. The relay only brokers the
  tunnel and pairing, and stays out of the data path. Grants and tokens stay
  on the Mac. This is the part that can carry a paid tier, priced per host Mac.

**7. The host stays awake while it is needed.** Remote work is no use if the
Mac sleeps, and a long local run suffers the same way. A setting, "Keep the
Mac awake while agents work", holds `caffeinate -i -w <daemon pid>` while any
agent runs or while a remote client has called in within the last N minutes.
- The setting does not depend on remote access and can ship before it.
- It is off by default. Enabling remote access turns it on, and the user can
  turn it off again.
- `-i` prevents idle sleep only. A closed lid still sleeps the Mac, and
  Settings says so.

**8. The phone client is a native Expo app that speaks the desktop protocol.**
A chat connector covers "drive Warpforge from an assistant". The phone covers
"see everything the Mac is doing": the task tree, the live transcript,
approvals and stage questions, keepers, changes and terminals. That needs the
desktop's own data, so the app talks to the daemon over the same WebSocket
JSON-RPC as the desktop, not over MCP.
- **Shared client package.** The protocol types (`desktop/src/protocol`), the
  daemon client with its reconnect and handshake (`desktop/src/daemon`), and
  the DOM-free logic in `desktop/src/lib` move into one TypeScript package
  that the desktop and the app both import. A protocol change then breaks both
  at typecheck instead of breaking the phone silently.
- **Expo with a development client and expo-router.** The app needs native
  modules, so Expo Go is not an option.
- **Native parts are adopted, screens are ours.** An MIT-licensed open-source
  app in the same space already ships the expensive native parts: a terminal
  on libghostty, a WebSocket with permessage-deflate, a native diff view and
  syntax highlighting, and a layout shell for phones, foldables and iPad. We
  take those, rename them, and keep their license notices beside them. Its
  screens and client runtime are built on its own domain model (threads,
  environments, an event-sourced orchestrator) and on Effect; about 60% of
  its app files import that runtime. Our screens (projects, tasks, chat,
  approvals, keepers, changes) are written on the shared client package.
- **Pairing.** Settings shows a QR code carrying the daemon's identity and a
  one-time secret in the URL fragment. The app exchanges it for a device
  session with an access level (decision 5). Settings lists paired devices
  and revokes them.
- **Per-method authorization.** Today the WebSocket token authorizes every
  method. A device session is checked on each call against a scope table in
  the daemon; an authenticated socket alone grants nothing.
- **Bandwidth.** `state.subscribe` sends a full snapshot. A phone on a mobile
  network needs compressed frames and subscriptions narrowed to what the
  screen shows.
- **Push.** The daemon sends notifications through the Expo push service
  itself: an outbound HTTPS call, no Warpforge server needed. The payload
  names the task and the kind of event ("waiting for approval"), never code,
  prompts or transcript text.
- **Terminal order.** The first terminal is xterm.js in a WebView on the
  existing PTY stream. The libghostty module replaces it when typing or
  scrolling proves the WebView insufficient.

*Rejected:*
- **A web build of the desktop UI (PWA).** It would reuse the most code, but
  the three-pane desktop layout does not fit a phone, iOS background push for
  web apps is limited, and gestures, haptics and the keyboard feel wrong.
- **Tauri mobile.** It keeps one toolchain, but it is a webview with the same
  layout problem, and its mobile plugins for push and native views are less
  mature than Expo's.
- **Forking the whole open-source app.** We would have to either rewrite the
  60% bound to its runtime, or make the daemon speak its protocol. Both tie us
  to a model without tasks, workflows, keepers or spaces.
- **Mutually authenticated QUIC from a Rust library on the phone.** It gives
  direct connections without a relay and pins identity well, but it costs
  cross-compiling the daemon's networking for iOS and Android plus NAT
  traversal. It stays an option for a later transport.
- **An external identity provider for the device session.** The Mac issues
  sessions itself. An account provider (Clerk or similar) is needed only
  for the relay in phase 3, and even then it only proves who may ask the Mac
  for a bootstrap credential.

## Invariants

1. **One tool registry, two transports.** A tool added to stdio exists over
   HTTP with the same schema; access level and allowlist filtering happen in
   the dispatcher, not per tool.
2. **The HTTP listener binds loopback only.** Exposure is always an explicit
   route the user set up, never a bind address.
3. **Every remote call carries a grant**: level, project allowlist, client
   name. No anonymous path, including `initialize` beyond metadata.
4. **Supervised never publishes or destroys without the Mac's approval.**
   A new tool must be classified before it ships; unclassified means Full only.
5. **Remote work is visible.** Anything a remote client starts sits under its
   orchestrator task and can be stopped from the desktop.
6. **The relay never holds session tokens.** Pairing is bound to a key the
   client proves; the relay brokers, it does not authenticate on the Mac's
   behalf.
7. **Revoking a grant ends its sessions now**, including open streams.
8. **A device session is authorized per method.** Every WebSocket method has
   a scope in the daemon's table; a method without one is refused to device
   sessions.
9. **Push carries no content.** A notification names a task and an event
   kind. Transcript text, code and prompts never leave the Mac through push.
10. **Adopted code keeps its notice.** Files taken from an MIT-licensed
    project keep their license and copyright notice beside them, and carry
    none of that project's names, icons or branding.

## Phases

1. **Connector.** Streamable HTTP transport over the shared dispatcher, OAuth
   with desktop consent, personal tokens, access levels and allowlists,
   Settings → Remote access (switch, grants, route check), keep-awake. Gap to
   close in the same phase: pull request tools (open, status, merge) are not in
   the MCP tool set yet, and a remote client needs them.
2. **Phone.** In order:
   - **Groundwork.** Extract the shared client package, add the per-method
     scope table, and add device sessions with QR pairing.
   - **First app.** An Expo shell with the adopted layout, then projects, the
     task list and the live chat with its composer, then approvals and stage
     questions.
   - **More screens.** Keepers, then changes and the diff, then push, then
     the terminal.
   The route is the user's own (LAN or Tailscale), as in phase 1.
3. **Relay.** Managed tunnels, an account through an external identity
   provider, device approval, and push for users without a direct route. The
   relay hands out bootstrap credentials bound to the device's key; sessions
   are still issued by the Mac (invariant 6).

## Open questions

- Should Supervised let a remote client open a pull request without approval,
  so that only merge waits? It probably should, because opening a PR publishes
  only to a review queue.
- Is the remote client's task one per client or one per conversation? One per
  client is simpler. One per conversation matches how chat assistants think.
- **How is remote access paid for?** Running Warpforge on the Mac stays free.
  Ideas so far:
  - Free for good: the phone app and direct pairing, for users who set up
    their own route.
  - Paid: the relay (works from any network without setup), background push
    without a direct route, and more host Macs.
  - The free tier could cover one to three hosts, or be a trial instead.
  - Nothing is sold inside the app. Payment happens on the website and the
    app only signs in, so the App Store's 15–30% share does not apply. The
    cost is that the app cannot point to the purchase.
  - Ship the free app with direct pairing first, then build the relay and
    billing against real use.
