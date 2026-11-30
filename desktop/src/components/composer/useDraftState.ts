import { useEffect, useState } from "react";

import { loadDraft, saveDraft } from "@/lib/composerDrafts";

/**
 * Composer text state that survives unmount and reload when a key is given.
 * The key is read once; remount the composer to switch sessions.
 * @param draftKey Session identity to persist under, or undefined to keep text in memory only.
 * @param initialValue Text to start with when nothing is saved.
 * @returns The text and its setter, as `useState` returns them.
 */
export function useDraftState(draftKey: string | undefined, initialValue: string) {
  const [value, setValue] = useState(() => (draftKey && loadDraft(draftKey)) || initialValue);
  useEffect(() => {
    if (draftKey) saveDraft(draftKey, value);
  }, [draftKey, value]);
  return [value, setValue] as const;
}
