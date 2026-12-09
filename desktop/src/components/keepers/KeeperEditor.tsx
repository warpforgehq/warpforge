import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { daemon } from "@/daemon";
import { DaemonRpcError } from "@/daemon/rpcError";
import { useBusy } from "@/hooks/useBusy";
import {
  changedFields,
  editKeeperFile,
  type KeeperFields,
  keeperIdFromName,
  readKeeperFields,
} from "@/lib/keeperFile";
import type { AgentConfig, KeeperEntry, KeeperPreset, KeeperWhen } from "@/protocol";

import { RunsOnFields, SELECT } from "./RunsOnFields";

/** What the editor opens on: an existing keeper file, or a new one. */
export type KeeperEditTarget = { kind: "edit"; entry: KeeperEntry } | { kind: "new" };

const WHEN_LABEL: Record<KeeperWhen, string> = {
  ci: "After CI",
  comments: "On review comments",
  commit: "On every commit",
  ready: "Before the pull request",
};

const SEVERITIES = ["critical", "high", "medium", "low"] as const;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      {children}
    </label>
  );
}

function failure(cause: unknown): string {
  return cause instanceof DaemonRpcError ? cause.detail : String(cause);
}

interface Loaded {
  text: string;
  fingerprint: string | null;
  initial: KeeperFields;
}

async function load(project: string, id: string): Promise<Loaded> {
  const file = await daemon.readKeeper(project, id);
  return { fingerprint: file.fingerprint, initial: readKeeperFields(file.text), text: file.text };
}

/**
 * Edit a keeper file, or write a new one, through the daemon's keeper writer.
 * A preset keeper shows the preset's prompt read-only until **Edit prompt**.
 * @param project The project whose keepers these are.
 * @param target The keeper to edit, or `new`; null keeps the dialog closed.
 * @param presets The built-ins, for a preset keeper's prompt.
 * @param agents The configured agents, for **Runs on**.
 * @param onClose Closes the dialog.
 * @param onSaved Called after a successful save.
 * @returns The dialog.
 */
export function KeeperEditor({
  project,
  target,
  presets,
  agents,
  onClose,
  onSaved,
}: {
  project: string;
  target: KeeperEditTarget | null;
  presets: readonly KeeperPreset[];
  agents: readonly AgentConfig[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [form, setForm] = useState<KeeperFields>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, run] = useBusy();
  const entry = target?.kind === "edit" ? target.entry : null;
  const definition = entry?.definition;
  const preset = presets.find((candidate) => candidate.id === definition?.preset);

  useEffect(() => {
    setError(null);
    setLoaded(null);
    setForm({});
    if (!entry) return;
    let live = true;
    load(project, entry.id)
      .then((next) => {
        if (!live) return;
        setLoaded(next);
        setForm(next.initial);
      })
      .catch((cause: unknown) => live && setError(failure(cause)));
    return () => {
      live = false;
    };
  }, [project, entry, target]);

  const set = (changes: KeeperFields) => setForm((prev) => ({ ...prev, ...changes }));
  const overriding = form.prompt !== undefined;
  const needsPrompt = !preset;
  const ready = Boolean(form.name?.trim() || preset) && (!needsPrompt || form.prompt?.trim());

  const save = () =>
    run(async () => {
      setError(null);
      if (!entry) {
        const id = keeperIdFromName(form.name ?? "");
        try {
          await daemon.saveKeeper(project, id, editKeeperFile("version: 1\n", form), null);
        } catch (cause) {
          if (cause instanceof DaemonRpcError && cause.code === "config_changed") {
            setError(`A keeper with the id "${id}" already exists. Pick another name.`);
          } else {
            setError(failure(cause));
          }
          return;
        }
      } else if (loaded) {
        const changes = changedFields(loaded.initial, form);
        try {
          if (Object.keys(changes).length > 0) {
            const text = editKeeperFile(loaded.text, changes);
            await daemon.saveKeeper(project, entry.id, text, loaded.fingerprint);
          }
        } catch (cause) {
          if (cause instanceof DaemonRpcError && cause.code === "config_changed") {
            setLoaded(await load(project, entry.id));
            setError(
              "The file changed on disk and was reloaded. Save again to write your changes over it.",
            );
          } else {
            setError(failure(cause));
          }
          return;
        }
      }
      onSaved();
      onClose();
    });

  const name = definition?.name ?? entry?.id ?? "";
  const defaultWhen =
    entry && loaded && !loaded.initial.when && definition
      ? `Default · ${WHEN_LABEL[definition.when]}`
      : "Default";
  const extraWhen = form.when && !["commit", "ready"].includes(form.when) ? [form.when] : [];

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-3 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{entry ? `Edit ${name}` : "New keeper"}</DialogTitle>
          <DialogDescription>
            {entry
              ? `Saved to .warpforge/keepers/${entry.id}, shared with everyone on the project.`
              : "A keeper with your own prompt, saved to .warpforge/keepers/ and shared with the project."}
          </DialogDescription>
        </DialogHeader>
        {entry && !loaded && !error ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : (
          <div className="flex flex-col gap-3">
            <Field label="Name">
              <Input
                aria-label="Name"
                value={form.name ?? ""}
                placeholder={preset?.name}
                onChange={(event) => set({ name: event.target.value })}
              />
            </Field>
            <Field label="Description">
              <Input
                aria-label="Description"
                value={form.description ?? ""}
                placeholder={preset?.description}
                onChange={(event) => set({ description: event.target.value })}
              />
            </Field>
            <Field label="When">
              <select
                aria-label="When"
                className={SELECT}
                value={form.when ?? ""}
                onChange={(event) => set({ when: event.target.value || undefined })}
              >
                <option value="">{defaultWhen}</option>
                <option value="commit">{WHEN_LABEL.commit}</option>
                <option value="ready">{WHEN_LABEL.ready}</option>
                {extraWhen.map((when) => (
                  <option key={when} value={when}>
                    {when}
                  </option>
                ))}
              </select>
            </Field>
            <RunsOnFields
              agents={agents}
              value={{ agent: form.agent, effort: form.effort, model: form.model }}
              onChange={(next) =>
                set({ agent: next.agent, effort: next.effort, model: next.model })
              }
            />
            <Field label="Paths (one glob per line, ! excludes; empty checks every file)">
              <Textarea
                aria-label="Paths"
                rows={2}
                className="font-mono text-xs"
                value={(form.paths ?? []).join("\n")}
                onChange={(event) =>
                  set({
                    paths: event.target.value
                      .split("\n")
                      .map((line) => line.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
            <Field label="Minimum severity">
              <select
                aria-label="Minimum severity"
                className={SELECT}
                value={form.min_severity ?? ""}
                onChange={(event) => set({ min_severity: event.target.value || undefined })}
              >
                <option value="">Default</option>
                {SEVERITIES.map((severity) => (
                  <option key={severity} value={severity}>
                    {severity}
                  </option>
                ))}
              </select>
            </Field>
            {preset && !overriding ? (
              <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                <div className="flex items-center justify-between">
                  <span>Prompt from the {preset.name} preset</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 text-xs"
                    onClick={() => set({ prompt: preset.prompt })}
                  >
                    Edit prompt
                  </Button>
                </div>
                <pre
                  aria-label="Preset prompt"
                  className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-2 font-sans text-[13px] leading-relaxed text-foreground"
                >
                  {preset.prompt}
                </pre>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <Field label="Prompt">
                  <Textarea
                    aria-label="Prompt"
                    rows={8}
                    className="text-[13px] leading-relaxed"
                    value={form.prompt ?? ""}
                    onChange={(event) => set({ prompt: event.target.value })}
                  />
                </Field>
                {preset && (
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      Your copy replaces the preset prompt and stops receiving its updates.
                    </p>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 text-xs"
                      onClick={() => set({ prompt: undefined })}
                    >
                      Reset to preset
                    </Button>
                  </div>
                )}
              </div>
            )}
            <Field label="Additional instructions (added after the prompt)">
              <Textarea
                aria-label="Additional instructions"
                rows={3}
                className="text-[13px] leading-relaxed"
                value={form.instructions ?? ""}
                onChange={(event) => set({ instructions: event.target.value })}
              />
            </Field>
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={saving || !ready || (entry !== null && !loaded)}
            onClick={() => void save()}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
