import { Button } from "@/components/ui/button";
import type { EffectiveProjectConfig, WorktreeDetected } from "@/protocol";
import { useUi } from "@/store/ui";
import { SettingsNote, SettingsSection, Toggle } from "@/views/settings/primitives";

import { ChipList, clearEdits, FieldRow, setEdits, TextField, useFieldScope } from "./fields";
import type { ConfigEdit } from "./useProjectConfig";

interface Props {
  view: EffectiveProjectConfig;
  edit: (edits: ConfigEdit[]) => void;
  readOnly: boolean;
}

/** The port range the project's services are allocated from. */
export function PortsSection(props: Props) {
  return (
    <SettingsSection id="config-ports" title="Ports" padded>
      <TextField
        {...props}
        path={["ports", "range"]}
        label="Range"
        hint="Ports this project uses"
        placeholder="e.g. 4100-4199"
        value={props.view.ports?.range ?? null}
      />
    </SettingsSection>
  );
}

/** Files copied and folders seeded into each task worktree, and the command run after. */
export function WorktreeSection(props: Props & { detected: WorktreeDetected }) {
  const { view, edit, readOnly, detected } = props;
  const copy = view.worktree?.copy ?? [];
  const copyPath = ["worktree", "copy"];
  const copyScope = useFieldScope(view, copyPath, "shared", copy.length ? copy : undefined, edit);
  const writeCopy = (next: string[]) =>
    edit(next.length ? setEdits(view, copyPath, next, copyScope.target) : clearEdits(copyPath));
  const seed = view.worktree?.seed ?? null;
  const seedPath = ["worktree", "seed"];
  const seedScope = useFieldScope(view, seedPath, "shared", seed ?? undefined, edit);
  const writeSeed = (next: string[]) => edit(setEdits(view, seedPath, next, seedScope.target));
  const envFiles = copy.length ? [] : detected.envFiles;
  const setupPath = ["worktree", "setup"];
  const seedsNodeModules = (seed ?? detected.seed).some(
    (dir) => dir === "node_modules" || dir.endsWith("/node_modules"),
  );
  const setupHint = view.worktree?.setup || !seedsNodeModules ? null : (detected.setup ?? null);
  return (
    <SettingsSection id="config-worktree" title="Worktree" padded>
      <FieldRow
        label="Copy"
        hint="Globs copied into each task"
        scope={copyScope}
        readOnly={readOnly}
      >
        <div className="flex flex-1 flex-wrap items-center gap-1">
          <ChipList
            items={copy}
            label="Add glob"
            placeholder="e.g. .env*"
            readOnly={readOnly}
            onChange={writeCopy}
          />
        </div>
      </FieldRow>
      {envFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 py-1 pl-[9.25rem] text-[0.75rem] text-muted-foreground">
          <span>
            <span className="font-mono">{envFiles.join(", ")}</span>{" "}
            {envFiles.length > 1 ? "are" : "is"} git-ignored and not copied into new worktrees.
          </span>
          {!readOnly && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-6 text-[0.75rem]"
              onClick={() => writeCopy(envFiles)}
            >
              Add to Copy
            </Button>
          )}
        </div>
      )}
      <FieldRow
        label="Seed"
        hint="Folders cloned into each task"
        scope={seedScope}
        readOnly={readOnly}
      >
        <div className="flex flex-1 flex-wrap items-center gap-1">
          {seed === null && (
            <span className="text-[0.75rem] text-muted-foreground">
              {detected.seed.length ? "Automatic:" : "Automatic: none found"}
            </span>
          )}
          {seed?.length === 0 && <span className="text-[0.75rem] text-muted-foreground">Off</span>}
          <ChipList
            items={seed ?? detected.seed}
            label="Add folder"
            placeholder="e.g. node_modules"
            readOnly={readOnly}
            muted={seed === null}
            onChange={writeSeed}
          />
          {seed !== null && !readOnly && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 text-[0.75rem]"
              onClick={() => edit(clearEdits(seedPath))}
            >
              Use automatic
            </Button>
          )}
        </div>
      </FieldRow>
      <TextField
        {...props}
        path={["worktree", "setup"]}
        label="Setup"
        hint="Runs in each new worktree"
        placeholder="e.g. bun install"
        value={view.worktree?.setup ?? null}
        mono
      />
      {setupHint && (
        <div className="flex flex-wrap items-center gap-2 py-1 pl-[9.25rem] text-[0.75rem] text-muted-foreground">
          <span>
            Seeded <span className="font-mono">node_modules</span> can lag the lockfile;{" "}
            <span className="font-mono">{setupHint}</span> brings it level in seconds.
          </span>
          {!readOnly && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-6 text-[0.75rem]"
              onClick={() => edit(setEdits(view, setupPath, setupHint, "shared"))}
            >
              Use as Setup
            </Button>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

/** `keepers.when: ready`: every keeper that would check each commit runs before the PR. */
export function KeepersSection(props: Props) {
  const { view, edit, readOnly } = props;
  const path = ["keepers", "when"];
  const on = view.keepers?.when === "ready";
  const scope = useFieldScope(view, path, "shared", on ? "ready" : undefined, edit);
  const write = (next: boolean) =>
    edit(next ? setEdits(view, path, "ready", scope.target) : clearEdits(path));
  return (
    <SettingsSection id="config-keepers" title="Keepers" padded>
      <FieldRow
        label="Before the PR"
        hint="Run all keepers before the pull request"
        scope={scope}
        readOnly={readOnly}
      >
        <Toggle
          id="config-keepers-ready"
          label="Run all keepers before the pull request"
          checked={on}
          disabled={readOnly}
          onChange={write}
        />
        <span className="text-[0.75rem] text-muted-foreground">
          A keeper whose file sets its own timing keeps it.
        </span>
      </FieldRow>
    </SettingsSection>
  );
}

/** Sibling repos the file links; membership is managed with spaces. */
export function LinkedSection({ linked }: { linked: string[] }) {
  const openSpaces = () => {
    const ui = useUi.getState();
    ui.openSettings();
    ui.setSettingsPage("spaces");
  };
  return (
    <SettingsSection
      id="config-linked"
      title="Linked repos"
      actions={
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 text-[0.75rem]"
          onClick={openSpaces}
        >
          Manage in Spaces & repos
        </Button>
      }
    >
      {linked.length === 0 ? (
        <SettingsNote>No linked repos.</SettingsNote>
      ) : (
        linked.map((path) => (
          <div key={path} className="truncate px-3.5 py-2 font-mono text-[0.75rem]" title={path}>
            {path}
          </div>
        ))
      )}
    </SettingsSection>
  );
}
