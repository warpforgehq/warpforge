import type { FileDoc, TaskDiff } from "@app/protocol";

import { BASES } from "./bases";
import { unchangedDoc } from "./orchestrate/files";

type Hunks = TaskDiff["files"][number]["hunks"];

/**
 * A file the run creates, as its diff shows it.
 * @param path Where the file goes.
 * @param text Its contents.
 * @returns The diff entry.
 */
export const added = (path: string, text: string) => ({
  hunks: [
    {
      lines: text.trimEnd().split("\n").map((line) => `+${line}`),
      newLines: text.trimEnd().split("\n").length,
      newStart: 1,
      oldLines: 0,
      oldStart: 0,
      resolution: null,
    },
  ],
  oldPath: null,
  path,
  status: "added" as const,
});

const side = (hunk: Hunks[number], dropped: "+" | "-") =>
  hunk.lines.filter((line) => !line.startsWith(dropped)).map((line) => line.slice(1));

/** Apply hunks to a file; throws when one does not match it. */
function patched(path: string, base: string, hunks: Hunks): string {
  const old = base.split("\n");
  const out: string[] = [];
  let at = 0;
  for (const hunk of hunks) {
    const before = side(hunk, "+");
    const start = hunk.oldStart - 1;
    if (before.join("\n") !== old.slice(start, start + before.length).join("\n")) {
      throw new Error(`demo: the diff of ${path} does not match its base at line ${hunk.oldStart}`);
    }
    out.push(...old.slice(at, start), ...side(hunk, "-"));
    at = start + before.length;
  }
  return [...out, ...old.slice(at)].join("\n");
}

/**
 * A `file.contents` reply that agrees with the diff the scene serves.
 * @param diff Every change the scene can show.
 * @param path The file asked for.
 * @returns Both sides of a changed file, or the file as it is in the project.
 */
export function docFromDiff(diff: TaskDiff, path: string): FileDoc {
  const file = diff.files.find((entry) => entry.path === path);
  if (!file) return unchangedDoc(path);
  if (file.status === "added") {
    const newText = `${file.hunks.flatMap((hunk) => side(hunk, "-")).join("\n")}\n`;
    return { newText, oldText: "", path, status: file.status };
  }
  const oldText = BASES[path] ?? "";
  return { newText: patched(path, oldText, file.hunks), oldText, path, status: file.status };
}
