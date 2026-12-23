<h1 align="center">Warpforge</h1>

<h2 align="center">Run parallel coding agents without losing the workspace.</h2>

<p align="center">
  An open-source, local-first agentic development environment for Claude Code, Codex, OpenCode, and other coding agents — one workspace for agent workflows, projects, dev services, ports, files, diffs, and human review.
</p>

<p align="center">
  <a href="https://github.com/warpforgehq/warpforge/releases/latest"><img src="https://img.shields.io/github/v/release/warpforgehq/warpforge?display_name=tag&label=download%20for%20macOS&color=7c9cff" alt="Latest release"></a>
  <a href="https://github.com/warpforgehq/warpforge/actions/workflows/ci.yml"><img src="https://github.com/warpforgehq/warpforge/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8bcf6a" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="https://warpforge.app/overview/">Docs</a> ·
  <a href="https://warpforge.app/concepts/why-warpforge/">Why Warpforge?</a> ·
  <a href="https://warpforge.app/concepts/agents/">Agents</a> ·
  <a href="https://warpforge.app/concepts/memory/">Memory</a> ·
  <a href="https://warpforge.app/guides/choosing-your-mode/">Modes</a> ·
  <a href="https://warpforge.app/guides/automations/">Automations</a> ·
  <a href="https://warpforge.app/reference/mcp-tools/">Agent tools</a> ·
  <a href="https://warpforge.app/guides/projects-and-runtime/">Projects &amp; runtime</a>
</p>

<p align="center">
  <img src="docs/images/task-detail.png" alt="Warpforge task view: agent conversation, live diff, and staged changes" width="100%">
</p>

Warpforge is an **agentic development environment (ADE)**: a desktop app that brings your coding agents, the projects they work on, and the review of their changes into one window. Claude Code, Codex, and OpenCode still do the coding. With Warpforge, you can:

- **Run tasks in parallel.** Give each task its own git worktree to keep its edits out of your main checkout.
- **Hand off bigger work.** Run a workflow where one agent implements, another reviews, and fixes loop back until the review passes or the workflow needs your input.
- **Show agents the running app.** Give them live service URLs, logs, and restart controls instead of pasting terminal output into chat.
- **Review before you ship.** Read the diff, revert individual hunks, commit, push, and open a pull request without leaving the task.
- **Explain things once.** Let agents share a local memory, so what Claude Code saves is there for Codex too.
- **Keep your current setup.** Work on your own machine with the agent logins you already have. You don't need a Warpforge account or an extra API key.

## Install

### macOS (Apple Silicon and Intel)

**Homebrew:**

```bash
brew install --cask ephor/tap/warpforge
```

**Or manually:**

1. Open the [latest Warpforge release](https://github.com/warpforgehq/warpforge/releases/latest).
2. Download `Warpforge_<version>_aarch64.dmg` on Apple Silicon or `Warpforge_<version>_x64.dmg` on Intel.
3. Open the DMG and drag **Warpforge** into **Applications**.
4. Launch it and select the coding agents you want enabled.

The build is signed with a Developer ID certificate and notarized by Apple, so it opens without Gatekeeper workarounds. It needs macOS 11 or newer and ships its own daemon — no Rust toolchain or source checkout required.

### Linux (Fedora / Debian / Ubuntu)

Every release ships `rpm`, `deb`, and `AppImage` alongside the macOS DMG.

**Via Homebrew (linuxbrew, AppImage):**

```bash
brew install --cask ephor/tap/warpforge
```

**Or natively (rpm / deb):**

```bash
# Fedora / RHEL / openSUSE
sudo dnf install ./Warpforge_<version>_amd64.rpm
# Debian / Ubuntu
sudo dpkg -i ./Warpforge_<version>_amd64.deb
# Any distro (AppImage)
chmod +x ./Warpforge_<version>_amd64.AppImage && ./Warpforge_<version>_amd64.AppImage
```

Download the assets from the [latest release](https://github.com/warpforgehq/warpforge/releases/latest) — `SHA256SUMS` is published alongside them.

**Updates are built in and signed.** The in-app updater is the primary update channel for both install methods — Homebrew performs the initial install, and Warpforge keeps itself current afterwards (`auto_updates` is declared in the cask, so `brew upgrade` never fights the built-in updater). Warpforge checks the release feed shortly after its daemon comes up, and on demand from the app. Downloading and installing are always explicit actions — nothing installs in the background. An update carries both the desktop UI and its matching daemon, verifies an exact version and protocol handshake, and is refused with a clear list of blockers while agent tasks or runtime transitions are still active rather than interrupting work.

> [!NOTE]
> macOS (Apple Silicon and Intel) and Linux x64 (Fedora 46+, Debian/Ubuntu via rpm/deb/AppImage) are validated desktop targets. Windows remains an opt-in preview.

Two features shell out to CLIs the app doesn't bundle: **Node.js/`npm`** for one-click agent install/update, and the **[GitHub CLI](https://cli.github.com/)** (`gh`, authenticated via `gh auth login`) for **Open pull request** — commit and push don't need it. See **[Install → Requirements](https://warpforge.app/getting-started/install/#requirements-beyond-the-app-itself)** for details.

### Reuse your existing agent login

Warpforge adds no model account or API-key layer. It looks for supported agent binaries on your `PATH`, speaks the [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) to them over stdio, and stores your enabled-agent selection locally. If Claude Code, Codex, or OpenCode is already installed and authenticated, that setup is reused as-is — the CLI keeps owning authentication, model access, and the coding itself.

## Why Warpforge?

AI-assisted development becomes a coordination problem long before it becomes a model problem: agents wait on each other, services collide on the same ports, logs hide in terminal tabs, and finished work scatters across chats, worktrees, and diffs. Warpforge turns that sprawl into one visible workflow — a sidebar for every project’s tasks, a runtime that travels with the task, human review at the moments that matter, and agents that bring in others when a task outgrows one session.

Read the full pitch in **[Why Warpforge?](https://warpforge.app/concepts/why-warpforge/)**

<p align="center">
  <img src="docs/images/new-task.png" alt="New Task composer in Agent mode, with the agent, starting branch, and a preview of the run" width="100%">
</p>

## Bring your own agents

Warpforge detects Claude Code, Codex, OpenCode, Qwen Code, Goose, Junie, Cursor, Pi, Grok Build, and Google Antigravity as globally installed binaries and speaks [ACP](https://agentclientprotocol.com/) to them over stdio — no separate Warpforge account, no new API key, your existing agent login just works. Any other ACP-compatible agent can be added with a custom command.

See **[Bring your own agents](https://warpforge.app/concepts/agents/)** for the full list and setup details.

## Orchestration and workflows

New Task has two modes. **Agent** is one conversation with one agent. It does the work itself by default; it can also hand bounded sub-tasks to other harnesses, or start a workflow, when that helps. They work where the agent does: in your project folder or in the task's own worktree. **Factory** runs a configured **workflow pipeline** from the start: a fixed `plan? → implement → verify? → review ⇄ fix` sequence, where each stage can use its own agent and model. It stops for your input at review limits and commits only when you ask for a draft pull request.

<p align="center">
  <img src="docs/images/workflow-pipeline.png" alt="Workflow pipeline with implement, review, and fix stages and a reviewer verdict" width="100%">
</p>

Details in **[Orchestration and workflows](https://warpforge.app/concepts/orchestration/)** — and **[Choosing your mode](https://warpforge.app/guides/choosing-your-mode/)** for when each is worth its cost.

## One memory, every harness

Claude Code reads `CLAUDE.md`, Codex reads `AGENTS.md`, OpenCode reads its own — teach one, and the other two still don't know. Warpforge gives them a single local store instead, with global and per-project scopes, full-text plus optional local-embedding search, and a **dreaming** pass that reviews stored facts against the codebase and *proposes* merges and corrections for you to approve — it never rewrites memory on its own.

Agents reach it through the same tool surface they use for everything else: **[more than 50 MCP tools](https://warpforge.app/reference/mcp-tools/)** covering the runtime (read a service's logs, restart it), the board (file a task), memory, scheduled automations, the in-app browser, and — for agents that can delegate — sub-agents and pipelines.

More in **[Cross-harness memory](https://warpforge.app/concepts/memory/)**.

## Projects and their runtime

Register a project once and Warpforge reads or creates `.warpforge/workspace.yaml`, brings its services online in dependency order with captured logs and readiness detection, and gives every project a predictable 100-port range starting at `4000` — no more `address already in use`. A local Rust daemon owns all state behind a WebSocket API, so task history and conversations are kept between sessions; quitting stops running services and agents. Review changed files as unified or split diffs, revert individual hunks, commit, push, and open a pull request from the same workspace.

Full guide: **[Projects and their runtime](https://warpforge.app/guides/projects-and-runtime/)** · config schema: **[Configuration reference](https://warpforge.app/reference/configuration/)**

## Build from source

Only needed to develop Warpforge itself or to run it where no build is published — the [installer](#install) above is the recommended path otherwise.

```bash
git clone https://github.com/warpforgehq/warpforge.git
cd warpforge/desktop
bun install
bun run tauri dev
```

Prerequisites, running the checks, and building a local bundle: **[Build from source](https://warpforge.app/getting-started/build-from-source/)**.

## CLI

The Rust binary runs the daemon the desktop app is built on; projects and agents are managed in the desktop app.

```bash
warpforge daemon   # run the local daemon by hand (development)
```

`install.sh` installs this as `wf` from published archives (macOS Apple Silicon only for now); it does not install the desktop app. Full command reference: **[CLI reference](https://warpforge.app/reference/cli/)**.

## Current scope

Warpforge is young software, shipped and built in the open: macOS (Apple Silicon and Intel) and Linux x64 are validated, Windows remains an unvalidated preview, and runtime state is local to one machine. See **[Architecture and current scope](https://warpforge.app/reference/architecture/)** for the full picture.

Bug reports, design feedback, and focused pull requests are welcome. If you use Warpforge on a real multi-agent workflow, sharing what felt smooth — and what still sent you back to terminal juggling — is especially useful. Release notes live in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
