<h1 align="center">Warpforge</h1>

<h3 align="center">From issue to draft PR.</h3>

<p align="center">
  Run several coding agents from one desktop app. They write code, test it in a browser and review each other's changes. You decide what to merge.
</p>

<p align="center">
  <a href="https://github.com/warpforgehq/warpforge/releases/latest"><img src="https://img.shields.io/github/v/release/warpforgehq/warpforge?display_name=tag&label=download&color=f0641e" alt="Latest release"></a>
  <a href="https://github.com/warpforgehq/warpforge/actions/workflows/ci.yml"><img src="https://github.com/warpforgehq/warpforge/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8bcf6a" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://warpforge.app/#demo"><b>Try the live demo</b></a> ·
  <a href="https://warpforge.app/getting-started/install/">Install</a> ·
  <a href="https://warpforge.app/overview/">Docs</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/images/task-detail.png" alt="A Warpforge task: the agent conversation, its sub-agents, the live diff and the changes to commit" width="100%">
</p>

## What you can do

- **[Work with any agent](https://warpforge.app/concepts/agents/).** Claude Code, Codex, OpenCode, Qwen Code, Goose, Junie, Cursor, Pi, Grok Build, Antigravity, or any other ACP agent. Your existing logins work; there is no Warpforge account or extra API key.
- **[Run tasks in parallel](https://warpforge.app/guides/working-in-a-task/).** A task can have its own git worktree, so its edits stay out of your checkout.
- **[Hand off a whole issue](https://warpforge.app/guides/factory/).** Factory plans, implements, tests and reviews it, fixes what the review finds, and can open a draft pull request.
- **[Let agents see the running app](https://warpforge.app/guides/projects-and-runtime/).** They get live URLs, logs, restarts and a [browser](https://warpforge.app/guides/browser/). Every project has its own port range, so services do not collide.
- **[Review in one place](https://warpforge.app/guides/changes-rail/).** Read the diff, revert hunks, commit, push and handle [pull requests](https://warpforge.app/guides/pull-requests/).
- **[Explain things once](https://warpforge.app/concepts/memory/).** All agents share one local memory.

## Install

macOS (Apple Silicon and Intel) and Linux x64:

```bash
brew install --cask ephor/tap/warpforge
```

Or download a `dmg`, `deb`, `rpm` or `AppImage` from the [latest release](https://github.com/warpforgehq/warpforge/releases/latest). Requirements, Linux steps and updates are in the **[install guide](https://warpforge.app/getting-started/install/)**. Windows is an unvalidated preview.

## Build from source

```bash
git clone https://github.com/warpforgehq/warpforge.git
cd warpforge/desktop
bun install
bun run tauri dev
```

Prerequisites and checks: **[Build from source](https://warpforge.app/getting-started/build-from-source/)**. How it fits together: **[Architecture](https://warpforge.app/reference/architecture/)**.

## Contributing

Warpforge is young and built in the open. Bug reports, design feedback and focused pull requests are welcome, especially from real work with several agents.

## License

[MIT](LICENSE)
