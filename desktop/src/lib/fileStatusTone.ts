/** A changed file's state as the Changes rail and the Explorer colour it. */
export type FileStatusKind =
  | "added"
  | "conflict"
  | "deleted"
  | "modified"
  | "renamed"
  | "unversioned";

/** Text colour per file state in the Changes rail. Unversioned files stay
 *  uncoloured: their group heading already says what they are. */
export const FILE_STATUS_TONE: Record<FileStatusKind, string> = {
  added: "text-git-added",
  conflict: "text-destructive",
  deleted: "text-muted-foreground",
  modified: "text-git-modified",
  renamed: "text-git-modified",
  unversioned: "",
};

/** The Explorer has no group headings, so unversioned files read as added,
 *  and deletions stay red because a folder holding only deletions has no
 *  struck-through name to mark it. */
export const EXPLORER_STATUS_TONE: Record<FileStatusKind, string> = {
  ...FILE_STATUS_TONE,
  deleted: "text-destructive",
  unversioned: "text-git-added",
};
