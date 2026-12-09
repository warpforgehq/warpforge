# Contributing

Keep changes focused on the standalone TypeScript Bridge. The Warpforge daemon,
its native MCP server, runner and Dashboard are maintained separately and are
not part of this repository’s contribution scope.

## Before opening a pull request

1. On macOS 13.5 or newer, install Node.js 24 and run `npm ci --ignore-scripts`.
2. Run `npm run typecheck` and `npm test`.
3. Run `npm run test:official` against the unmodified official Warpforge 0.35.3
   binary and its fixtures. The suite fails if release assets are missing; it
   must finish with zero failures and zero skipped acceptance tests. Use only a
   disposable daemon and project, never a production installation.
4. Check `git diff --check` and confirm no local config, state files, tokens,
   personal paths or deployment records are included.
5. Update the README when changing configuration, security behavior, supported
   Warpforge protocol versions, or known limitations.

Keep daemon methods on the explicit allowlist in `src/daemon/client.ts`. Any new
write tool must remain project-scoped, require the write scope, and have tests
for refusal, timeout and uncertain outcomes. Preserve fail-closed behavior for
ownership and project-path checks. Keep the Dashboard and `project_activity`
outside this companion repository.
