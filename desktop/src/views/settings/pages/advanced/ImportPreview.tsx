import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type PlanAction,
  type PlanItem,
  type PlanSection,
  planImport,
  type ProjectChoices,
} from "@/lib/settingsBundle/plan";
import { type PendingImport, runImport } from "@/lib/settingsBundle/session";

const SECTION_LABELS: Record<PlanSection, string> = {
  projects: "Projects",
  spaces: "Spaces",
  agents: "Agents & models",
  automations: "Automations",
  smiths: "Smiths",
  memory: "Memory",
  preferences: "Preferences",
};

const ACTION_LABELS: Record<PlanAction, string> = {
  add: "Add",
  replace: "Replace",
  merge: "Merge",
  unchanged: "No change",
  skip: "Skip",
};

const ACTION_TONES: Record<PlanAction, string> = {
  add: "text-emerald-600 dark:text-emerald-400",
  replace: "text-amber-600 dark:text-amber-400",
  merge: "text-sky-600 dark:text-sky-400",
  unchanged: "text-muted-foreground",
  skip: "text-muted-foreground line-through",
};

function PlanRow({ item }: { item: PlanItem }) {
  return (
    <li className="flex items-baseline gap-3 py-0.5 text-[0.8125rem]">
      <span className={`w-20 shrink-0 text-[0.75rem] ${ACTION_TONES[item.action]}`}>
        {ACTION_LABELS[item.action]}
      </span>
      <span className="min-w-0 truncate">{item.label}</span>
      {item.detail && (
        <span className="min-w-0 truncate text-[0.75rem] text-muted-foreground">{item.detail}</span>
      )}
    </li>
  );
}

export function ImportPreview({
  pending,
  onClose,
}: {
  pending: PendingImport;
  onClose: () => void;
}) {
  const [choices, setChoices] = useState<ProjectChoices>({});
  const [applying, setApplying] = useState(false);
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const plan = useMemo(
    () => planImport(pending.bundle, pending.local, (path) => pending.existing.has(path), choices),
    [pending, choices],
  );
  const sections = Object.keys(SECTION_LABELS) as PlanSection[];

  const chooseFolder = async (name: string) => {
    const picked = await openDialog({
      directory: true,
      multiple: false,
      title: `Folder for ${name}`,
    });
    if (typeof picked === "string") setChoices((current) => ({ ...current, [name]: picked }));
  };

  const apply = async () => {
    setApplying(true);
    try {
      const failed = await runImport(pending, plan);
      if (failed.length === 0) window.location.reload();
      else setWarnings(failed);
    } catch (error) {
      toast.error("Import failed", {
        description: error instanceof Error ? error.message : String(error),
      });
      setApplying(false);
    }
  };

  if (warnings) {
    return (
      <Dialog open onOpenChange={() => window.location.reload()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Imported with some problems</DialogTitle>
            <DialogDescription>
              Everything else was imported. The app reloads to apply it.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-64 list-disc overflow-auto pl-5 text-[0.8125rem]">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button type="button" size="sm" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !applying && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import settings</DialogTitle>
          <DialogDescription>
            Review what changes. Nothing is written until you import.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-4 overflow-auto pr-1">
          {plan.missing.length > 0 && (
            <section>
              <h3 className="mb-1 text-[0.8125rem] font-medium">Folders not on this Mac</h3>
              <ul className="space-y-1.5">
                {plan.missing.map((project) => (
                  <li
                    key={project.name}
                    className="flex flex-wrap items-center gap-2 text-[0.8125rem]"
                  >
                    <span className="font-medium">{project.name}</span>
                    <span className="min-w-0 flex-1 truncate text-[0.75rem] text-muted-foreground">
                      {project.choice ?? `Skipped. It was at ${project.path}`}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void chooseFolder(project.name)}
                    >
                      Choose folder…
                    </Button>
                    {project.choice && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setChoices((current) => ({ ...current, [project.name]: null }))
                        }
                      >
                        Skip
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {sections.map((section) => {
            const items = plan.items.filter((item) => item.section === section);
            if (items.length === 0) return null;
            return (
              <section key={section}>
                <h3 className="mb-1 text-[0.8125rem] font-medium">{SECTION_LABELS[section]}</h3>
                <ul>
                  {items.map((item) => (
                    <PlanRow key={`${item.label}:${item.detail ?? ""}`} item={item} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
        <DialogFooter>
          <Button type="button" size="sm" variant="ghost" disabled={applying} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={applying} onClick={() => void apply()}>
            {applying ? "Importing…" : "Import and reload"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
