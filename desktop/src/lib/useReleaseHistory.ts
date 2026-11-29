import { useEffect, useState } from "react";

import { loadReleaseHistory, type ReleaseHistoryEntry } from "@/lib/releaseNotes";

/**
 * Loads the releases between the version a user ran and the one they updated
 * to, showing the fallback notes until the changelog arrives.
 * @param fromVersion Version the user ran before the update, when known.
 * @param toVersion Version being installed or now running.
 * @param fallbackNotes Notes published with the update feed for `toVersion`.
 * @returns Releases to show, newest first.
 */
export function useReleaseHistory(
  fromVersion: string | undefined,
  toVersion: string,
  fallbackNotes?: string,
): ReleaseHistoryEntry[] {
  const [history, setHistory] = useState<ReleaseHistoryEntry[]>(() =>
    toVersion ? [{ version: toVersion.replace(/^v/, ""), notes: fallbackNotes ?? "" }] : [],
  );

  useEffect(() => {
    if (!toVersion) {
      setHistory([]);
      return;
    }
    let cancelled = false;
    setHistory([{ version: toVersion.replace(/^v/, ""), notes: fallbackNotes ?? "" }]);
    void loadReleaseHistory(fromVersion, toVersion, fallbackNotes).then((releases) => {
      if (!cancelled) setHistory(releases);
    });
    return () => {
      cancelled = true;
    };
  }, [fromVersion, toVersion, fallbackNotes]);

  return history;
}
