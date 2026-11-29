import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { exportSettings, type PendingImport, prepareImport } from "@/lib/settingsBundle/session";

import { SettingsRow, SettingsSection, Toggle } from "../../primitives";
import { ImportPreview } from "./ImportPreview";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SettingsTransfer() {
  const [includeMemory, setIncludeMemory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const runExport = async () => {
    setBusy(true);
    try {
      const saved = await exportSettings(includeMemory);
      if (saved) toast.success("Settings exported", { description: saved });
    } catch (error) {
      toast.error("Export failed", { description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      setPending(await prepareImport(await file.text()));
    } catch (error) {
      toast.error("Can't import this file", { description: errorText(error) });
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  return (
    <SettingsSection title="Export / Import">
      <SettingsRow
        id="settings-export"
        title="Export settings"
        description="Save your preferences, agents, projects, spaces, automations and Smiths to one file."
        hint="Sign-ins, tokens and account credentials are never included; sign in again on the new Mac."
        control={
          <div className="flex flex-col items-end gap-1.5">
            <div className="flex items-center gap-2">
              <span className="text-[0.75rem] text-muted-foreground">Include memory</span>
              <Toggle
                id="settings-export-memory"
                label="Include memory"
                checked={includeMemory}
                onChange={setIncludeMemory}
              />
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={runExport}>
                Export…
              </Button>
            </div>
            <p className="max-w-[40ch] text-right text-[0.6875rem] text-muted-foreground">
              Prompts, Smith instructions and memory are saved as written — check them for anything
              private before sharing the file.
            </p>
          </div>
        }
      />
      <SettingsRow
        id="settings-import"
        title="Import settings"
        description="Load an exported file. You see what changes before anything is written."
        control={
          <>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              className="hidden"
              aria-label="Settings file"
              onChange={(event) => void readFile(event.target.files?.[0])}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              Import…
            </Button>
          </>
        }
      />
      {pending && <ImportPreview pending={pending} onClose={() => setPending(null)} />}
    </SettingsSection>
  );
}
