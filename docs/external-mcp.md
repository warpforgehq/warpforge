# Connect an external MCP client to Factory

An externally started Warpforge daemon can listen for owner-authenticated Streamable HTTP on a separate loopback port. The listener is enabled with `warpforge daemon --external-mcp /absolute/path/config.json`. The desktop and the internal agent bridge keep their usual connections. The external catalog contains `health`, `get_quotas`, `create_task`, `list_tasks`, `get_task` and `cancel_task`.

## Start on macOS

Use a native build from this branch. Register a dedicated project checkout in Warpforge. Set its Factory concurrency to **2** and enable the native Codex and Claude ACP harnesses. Check their subscription sign-ins under the macOS user who will run the daemon. A LaunchAgent starts at login, so check that its PATH can find Node, Git, GitHub CLI and both harnesses. Sign in to GitHub CLI as this macOS user when enabling Draft PR delivery.

Keep the pilot config in a private directory. Use one Warpforge daemon per macOS user. The desktop can attach to the externally started daemon through the normal endpoint file, and the daemon uses the user's normal Warpforge database. A registered project needs the same absolute canonical checkout path in the config below and in Warpforge. The checkout needs one GitHub origin for fetch and push.

Save an initial configuration as `external-mcp.json`. The example starts with read access and leaves task admission disabled.

```json
{
  "port": 8789,
  "resource": "https://your-canonical-resource.example/mcp",
  "issuer": "https://your-auth0-domain.example/",
  "jwks": "https://your-auth0-domain.example/.well-known/jwks.json",
  "owner_subject": "auth0|your-owner-subject",
  "repository": "owner/repository",
  "project": "exact-registered-project-name",
  "project_path": "/absolute/canonical/path/to/pilot-checkout",
  "base": "main",
  "deployment_isolation_confirmed": false,
  "checks": []
}
```

For a foreground smoke check, run the daemon with the flag above. Then request `http://127.0.0.1:8789/.well-known/oauth-protected-resource/mcp` and confirm that it names the expected resource and issuer. An unauthenticated POST to `/mcp` must respond with `401` and advertise the resource metadata URL.

Use this user LaunchAgent skeleton once the foreground smoke check passes. Save it as `~/Library/LaunchAgents/local.warpforge.external-mcp.plist` and replace the example paths. Create its log directory with mode `0700` first.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.warpforge.external-mcp</string>
  <key>ProgramArguments</key>
  <array>
    <string>/absolute/path/to/warpforge</string>
    <string>daemon</string>
    <string>--external-mcp</string>
    <string>/absolute/private/external-mcp.json</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>WARPFORGE_DAEMON_STDIO</key><string>inherit</string>
    <key>PATH</key><string>/absolute/node/bin:/absolute/agents/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/absolute/private/logs/warpforge.log</string>
  <key>StandardErrorPath</key><string>/absolute/private/logs/warpforge-error.log</string>
</dict>
</plist>
```

```sh
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.warpforge.external-mcp.plist"
launchctl print "gui/$(id -u)/local.warpforge.external-mcp"
```

## Connect ChatGPT with OAuth

1. Provision a separate [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) for the ChatGPT workspace. Forward its HTTP target to `http://127.0.0.1:8789/mcp` with OAuth discovery enabled and its own tunnel runtime credential. Use the canonical HTTPS MCP URL for that connection as the `resource` in the daemon config and as the Auth0 API identifier.
2. In Auth0 create an RS256 API for that resource. Use a separate delegated authorization-code client, the exact callback shown by ChatGPT, and PKCE S256. Grant the client only the required delegated scopes. For RFC 8707 discovery, confirm that Auth0 maps the OAuth `resource` to the registered API audience. Use the tenant's signing-key URL and the owner user's exact opaque subject in the daemon config. See [Auth0 resource compatibility](https://support.auth0.com/center/s/article/mcp-audience-error-with-auth0) and [OpenAI OAuth](https://developers.openai.com/plugins/build/auth).
3. Start the new tunnel client with its own profile or credentials. For the client used with an HTTP loopback target, the equivalent arguments are shown below. Supply the runtime key to that process through its private environment or profile. Run `doctor` with the same configuration to check tunnel readiness.
4. In ChatGPT Plugins choose **Add custom MCP server**, select **Tunnel**, choose the dedicated tunnel, and set **OAuth**. Test `health` and `get_quotas` before granting write scopes. A quota snapshot exposes its provider source, polling time, reset windows and errors. Missing snapshots or windows remain unavailable.

```sh
tunnel-client run --control-plane.tunnel-id YOUR_NEW_TUNNEL_ID \
  --control-plane.api-key env:WARPFORGE_TUNNEL_KEY \
  --mcp.server-url http://127.0.0.1:8789/mcp \
  --mcp.oauth-discovery auto \
  --mcp.oauth-trusted-origin https://your-auth0-domain.example \
  --harpoon.allow-plaintext-http --health.listen-addr 127.0.0.1:8790
```

The OAuth scopes are `warpforge:read` for all calls, `warpforge:run` for creation or cancellation, and `warpforge:deliver` for creation with automatic Draft PR delivery. This is Streamable HTTP with JSON replies and polling. A missing `Origin` is permitted for a server-side client. Set the optional `origin` field if a client sends an explicit trusted web origin.

## Authorize one task and required checks

Use the following fields in the request file, in this order. The approved workflow fixes Codex as implementer and Claude as reviewer, with two review rounds and at most one fix.

```json
{
  "operation_key": "owner-chosen-unique-key",
  "repository": "owner/repository",
  "base": "main",
  "title": "Short approved task title",
  "instructions": "Exact approved scope and regression expectations",
  "workflow": "review-loop",
  "implementer": "codex",
  "reviewer": "claude",
  "authorize_draft": true
}
```

Before enabling draft delivery, inspect branch access, GitHub Actions triggers and every connected deployment integration. Confirm the Factory task branch and draft can be published safely. Set `deployment_isolation_confirmed` to true only after that check. Configure required checks as objects with an absolute `program`, an `args` array, optional `env` and a `timeout_seconds` between 1 and 2400. Commands are selected locally and executed directly from the task worktree. For Playwright use a dedicated port and its JSON reporter. For macOS Chromium hardware verification, first check that the repository's Metal launch options actually expose WebGL2.

Copy the approved key to `approved_operation`. Compute `approved_request_sha256` for the exact task (compact UTF-8 JSON with the field order above). For example:

```sh
python3 -c 'import hashlib,json,sys; v=json.load(open(sys.argv[1])); fields="operation_key repository base title instructions workflow implementer reviewer authorize_draft".split(); print(hashlib.sha256(json.dumps({k:v[k] for k in fields},ensure_ascii=False,separators=(",",":")).encode()).hexdigest())' request.json
```

Reload the daemon while it is idle, then make the `create_task` call through ChatGPT. Reuse the same key and payload for a retry. The native Factory queues the task in its isolated worktree. `get_task` shows the stage, reviewer verdict, task branch verification evidence and Draft PR URL. The tool reports bounded workflow summaries. Raw verification logs stay in the private Warpforge state directory. A checkout change marks previous verification as no longer current. If a browser or Node suite reports skipped tests, the verification result records that count and leaves publication blocked.

A disconnected MCP client does not own the Factory task. Reconnect and use the same task ID. A lost agent can leave the workflow paused at its existing Warpforge barrier. Resume the task from the matching desktop if needed. During an active submission, `cancel_task` reports that delivery has already begun. If confirmation is pending, the usual Factory sweep checks GitHub again. Cancellation between checks preserves the worktree and stops reconciliation. Inspect GitHub before any manual action on an unconfirmed publication. Warpforge reconciles a matching draft by exact repository, base, head branch and candidate commit.
