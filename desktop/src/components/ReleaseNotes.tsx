import { ExternalLink } from "lucide-react";

import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { openExternalLink } from "@/lib/externalLinks";
import {
  parseReleaseNotes,
  releasePageUrl,
  type ReleaseHistoryEntry,
  type ReleaseNoteSection,
} from "@/lib/releaseNotes";

function NoteSections({ sections }: { sections: ReleaseNoteSection[] }) {
  return (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      {sections.map((section) => (
        <section key={section.label ?? "intro"} className="space-y-2">
          {section.label && (
            <h4 className="text-[0.75rem] font-medium text-muted-foreground">{section.label}</h4>
          )}
          <Markdown density="comfortable" className="[&>ul]:space-y-3">
            {section.body}
          </Markdown>
        </section>
      ))}
    </div>
  );
}

/**
 * Release notes grouped under quiet labels, or a link to the release page when there are none.
 * @param props.version Version the notes belong to.
 * @param props.notes Raw release notes markdown.
 * @param props.history Releases to show instead of a single note set, newest first.
 * @returns The rendered notes.
 */
export function ReleaseNotes({
  version,
  notes,
  history,
}: {
  version: string;
  notes?: string;
  history?: ReleaseHistoryEntry[];
}) {
  const entries = (history && history.length > 0 ? history : [{ version, notes }])
    .map((entry) => ({ ...entry, sections: parseReleaseNotes(entry.notes) }))
    .filter((entry) => entry.sections.length > 0);

  if (entries.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 text-sm text-muted-foreground">
        <p>No release notes came with this update. They are on the release page.</p>
        <Button onClick={() => void openExternalLink(releasePageUrl(version))} variant="outline">
          <ExternalLink /> View release on GitHub
        </Button>
      </div>
    );
  }

  if (entries.length === 1) {
    return <NoteSections sections={entries[0].sections} />;
  }

  return (
    <div className="min-w-0 space-y-6">
      {entries.map((entry, index) =>
        index === 0 ? (
          <section key={entry.version} className="min-w-0 space-y-3">
            <h3 className="text-sm font-semibold">Version {entry.version}</h3>
            <NoteSections sections={entry.sections} />
          </section>
        ) : (
          <details key={entry.version} className="min-w-0">
            <summary className="cursor-pointer select-none text-sm font-medium text-muted-foreground hover:text-foreground">
              Version {entry.version}
            </summary>
            <div className="mt-3">
              <NoteSections sections={entry.sections} />
            </div>
          </details>
        ),
      )}
    </div>
  );
}
