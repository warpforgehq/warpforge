const PREFIX = "wf-draft:";

/**
 * Reads the unsent composer text saved for a chat session.
 * @param key Session identity, the task id.
 * @returns The saved text, or an empty string when there is none.
 */
export function loadDraft(key: string): string {
  try {
    return window.localStorage.getItem(PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

/**
 * Saves the unsent composer text for a chat session; empty text removes the entry.
 * @param key Session identity, the task id.
 * @param text Current composer text.
 */
export function saveDraft(key: string, text: string): void {
  try {
    if (text) window.localStorage.setItem(PREFIX + key, text);
    else window.localStorage.removeItem(PREFIX + key);
  } catch {
    // Storage refused (private mode, full quota): the draft lives only in memory.
  }
}
