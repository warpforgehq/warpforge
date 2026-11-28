import { ExternalLink } from "lucide-react";

import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { openExternalLink } from "@/lib/externalLinks";
import { parseReleaseNotes, releasePageUrl } from "@/lib/releaseNotes";

/**
 * Release notes grouped under quiet labels, or a link to the release page when there are none.
 * @param props.version Version the notes belong to.
 * @param props.notes Raw release notes markdown.
 * @returns The rendered notes.
 */
export function ReleaseNotes({ version, notes }: { version: string; notes?: string }) {
  const sections = parseReleaseNotes(notes);

  if (sections.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 text-sm text-muted-foreground">
        <p>No release notes came with this update. They are on the release page.</p>
        <Button onClick={() => void openExternalLink(releasePageUrl(version))} variant="outline">
          <ExternalLink /> View release on GitHub
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {sections.map((section) => (
        <section key={section.label ?? "intro"} className="space-y-2">
          {section.label && (
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {section.label}
            </h3>
          )}
          <Markdown density="comfortable" className="[&>ul]:space-y-3">
            {section.body}
          </Markdown>
        </section>
      ))}
    </div>
  );
}
