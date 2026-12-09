# 0037 — Settings move between Macs as one versioned bundle, with no secrets in it

**Status:** accepted (2026-11-29) · backlog #170 phase 1 and #178 phase 2 · touches 0007 (automations), 0027 (Smiths), 0032 (rail pins), 0034 (spaces)

## Context

A user setting up a second Mac had to rebuild everything by hand: theme and
panel layout, agents and model picks, registered projects, spaces,
automations, Smiths and pins. The data lives in two places. The daemon owns
the projects registry, spaces, agent configuration, automations, Smiths and
memory. Before phase 2, the desktop kept preferences in zustand stores persisted to
localStorage (`wf-ui`, `wf-voice`, `wf-panels`, `wf-pins`, `wf-tabs`).

## Decisions

**One JSON file, `warpforge-settings-<date>.json`, with `kind` and
`schemaVersion`.** `kind: "warpforge-settings"` tells a bundle from any other
JSON; `schemaVersion` (currently 1) is checked before anything else is read. A
bundle newer than the app is refused with "update Warpforge"; an older one is
read, and missing sections are treated as empty. Sections: `desktop`,
`agents`, `projects`, `spaces`, `automations`, `smiths`, and `memory` only
when the user ticked **Include memory**. *Rejected:* a zip of the raw files
(`projects.json`, `spaces.json`, localStorage) — it would carry caches and
credentials, and it ties the format to storage layouts that change.

**The desktop builds and applies the bundle through daemon RPCs.**
Export reads the snapshot (agents, projects, spaces) and `automation.list`,
`smiths.list`/`smiths.get`, `memory.list`. Import writes through
`project.add`, `space.create`/`space.addMember`, `agents.update`,
`automation.create`/`automation.update`, `smiths.create`/`smiths.update` and
`memory.store`, so every daemon invariant (the automations mirror of 0007,
one space per project of 0034, Smith identity holds of 0027) is enforced by
the code that already owns it. A failed step is reported and the rest
proceeds. Phase 2 moves the desktop section's persistence to the daemon.
The desktop continues to coordinate the bundle, preview and ID remapping.

**Two Tauri commands, nothing more.** `save_settings_bundle` opens the native
save dialog and writes the file, so the web view never supplies a write path.
`directories_exist` checks the bundle's folders for the preview. Import reads
the file through a file input.

**Shared desktop preferences use the portable fields from the bundle, plus
every rail pin.** The daemon accepts appearance, zoom, notifications,
confirmations, pickers, project sections, panel sizes, portable voice
preferences and all rail pins — task, project, space, Smith and channel —
in rail order. `settings.json` lives on the same Mac as the tasks, spaces
and Smiths those pins point at, so their IDs are valid there; only a move
to another Mac needs translation, and the bundle does that: export leaves
task pins out, import remaps space and Smith pins to the destination's IDs.
Rail cleanup removes a pin whose task, space or Smith is gone. A project
pin stays saved and appears on the rail when its project is registered on
this Mac. Navigation state, filters, selections, caches, tabs, the New
Task Smith and the microphone selection stay local. The keep-awake setting
(0038) travels in the bundle as an optional field. The app waits for the
preference write to finish before reloading after an import.

**The daemon owns `~/.warpforge/settings.json`.** The `desktop` object uses
the bundle's portable preference fields. `settings.get` reads it and
`settings.patch` atomically replaces the supplied fields. A patch leaves
sibling fields intact. If two writes change the same field, the last
accepted write wins. `settings.subscribe` registers the connection for
`settings.changed` notifications. The daemon checks for changes from hand
edits and sync software while clients are subscribed. Removing a preference
from the file restores its default. An invalid JSON document is left on disk
for the user to repair.

**The first desktop connection seeds missing fields once.** The desktop
reads the existing Zustand caches after their version migrations and asks
the daemon to seed any missing fields in one write. The file records
`localStorageMigrated` so an older cache cannot seed fields again. The
WebView still uses localStorage for first paint, unacknowledged edits and
machine-local data such as microphone choice, tabs and selections. On connection it sends pending edits, reads authoritative
preferences and refreshes the cache. Export and import preview wait for
that reconciliation.

**Merge rules — an import is idempotent:**

- *Projects* by name. An existing name keeps this machine's folder. A missing
  folder is listed in the preview; the user picks another folder or skips the
  project. A skipped project takes its automations, its Smiths (by home
  project) and its memory with it, and drops out of spaces and pins.
- *Spaces* by name, case-insensitive. An existing space only gains members it
  lacks; loose folders that don't exist here are dropped.
- *Agents* by id. An existing agent keeps this machine's `acpCommand` and
  takes only `displayName`, `enabled`, `models` (when non-empty) and
  `lastModel` from the bundle: the exported command has lost its inline env
  and may name a path that exists only on the source machine. A missing agent
  is added with the bundle's command.
- *Automations* by project and name; *Smiths* by name. An existing entry is
  replaced by the bundle's version, and left alone when it is already equal.
- *Memory* by scope and text; only new entries are stored. Smith journals are
  never exported.
- *Pins* are a union keyed by what they point at. Space and Smith pins are
  re-pointed at this machine's ids; pins to skipped items are dropped. Task
  pins and tabs are never exported, and are ignored in older bundles.
- *Preferences* take the bundle's values.

## Invariants

1. **No credential ever enters the bundle.** (`lib/settingsBundle/`) Every
   section is copied field by field from an allowlist, then `stripSecrets`
   drops any key that names a token, secret, password, credential, API key,
   account id, cookie or vault, at any depth. Agent commands lose leading
   `NAME=value` assignments. Smiths lose `accountId`; accounts and vault
   contents are never read. `settingsBundle.test.ts` seeds known secrets and
   fails if one appears. A new section goes through the same allowlist.
2. **The schema version is checked before any section is read.** A change that
   alters the meaning of an existing field bumps `schemaVersion` and adds a
   reader for the old one.
3. **Importing twice changes nothing the second time.** Every section above
   has a match key; a new section needs one before it ships.
4. **Import writes daemon-owned data through the daemon's RPCs.** This covers
   desktop preferences, projects, spaces and the memory database.
5. **Import runs its steps in order, one at a time:** projects, spaces, agents,
   automations, Smiths, memory, then desktop preferences. Later steps refer to
   what earlier ones created.
6. **The preference allowlist is declared twice and must match.** The desktop
   lists keys in `store/preferences/fields.ts`; the daemon accepts the same keys
   in `server/settings/schema.rs`. A Rust test reads the TypeScript lists and
   fails when either side adds a key alone.

## Phases

1. Export and import in Settings → Advanced (#170).
2. Daemon-owned desktop preferences that survive a WebView data reset (#178).
