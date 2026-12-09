import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { useUi } from "@/store/ui";

import { daemon } from "../../daemon";
import { keysByRepo } from "./repoKeys";
import { reportGitFailure } from "./reportGitFailure";

export interface RepoName {
  repo: string | null;
  name: string;
}

function lastLine(cause: unknown): string {
  const detail = cause instanceof Error ? cause.message : String(cause);
  const lines = detail.split("\n").filter((line) => line.trim().length > 0);
  return lines[lines.length - 1]?.trim() ?? detail;
}

/**
 * Message, amend and drafting state of the rail's commit box, plus the commit.
 * Checked files in several repositories commit once per repository, in rail
 * order, with one message; the commit is not atomic and reports per repository.
 * @param taskId Task whose repositories are committed to.
 * @param repos Repositories in rail order, the task's own (null) first.
 * @param staged Checked file keys (see `repoKey`).
 * @param allPaths Every file key, to send `files: null` when a repository is fully checked.
 * @param onCommitted Runs after at least one repository committed.
 * @returns The form's state and actions.
 */
export function useCommitForm({
  taskId,
  repos,
  staged,
  allPaths,
  onCommitted,
}: {
  taskId: string;
  repos: RepoName[];
  staged: Set<string>;
  allPaths: string[];
  onCommitted: () => void;
}) {
  const [message, setMessage] = useState("");
  const [amendChecked, setAmend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const textGenAgentId = useUi((s) => s.textGenAgentId);
  const textGenModel = useUi((s) => s.textGenModel);

  const order = useMemo(() => repos.map((r) => r.repo), [repos]);
  const checked = useMemo(() => keysByRepo(staged, order), [order, staged]);
  const spansRepos = checked.length > 1;
  const amend = amendChecked && !spansRepos;
  const target = checked[0]?.repo ?? null;
  const nameOf = (repo: string | null) => repos.find((r) => r.repo === repo)?.name ?? repo ?? "";

  useEffect(() => {
    if (spansRepos) setAmend(false);
  }, [spansRepos]);

  /**
   * Turning on amend fills the box with the commit being rewritten, so the
   * message is there to edit instead of having to be retyped. Anything the user
   * wrote themselves is left alone, and unchecking only takes back a message we
   * put there ourselves.
   */
  const prefilledMessage = useRef<string | null>(null);
  const toggleAmend = async (next: boolean) => {
    setAmend(next);
    if (!next) {
      if (prefilledMessage.current !== null && message === prefilledMessage.current) {
        setMessage("");
      }
      prefilledMessage.current = null;
      return;
    }
    if (message.trim().length > 0) return;
    try {
      const last = target
        ? await daemon.lastCommitMessage(taskId, target)
        : await daemon.lastCommitMessage(taskId);
      if (!last) return;
      prefilledMessage.current = last;
      setMessage((current) => (current.trim().length > 0 ? current : last));
    } catch (e) {
      reportGitFailure("Could not read the last commit message", e);
    }
  };

  const canCommit = !busy && staged.size > 0 && (message.trim().length > 0 || amend);

  const commit = async () => {
    setBusy(true);
    const totals = new Map(keysByRepo(allPaths, order).map((g) => [g.repo, g.paths.length]));
    const done: string[] = [];
    const failed: { name: string; cause: unknown }[] = [];
    for (const group of checked) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one repository after another, in rail order
        await daemon.request("git.commit", {
          amend,
          files: group.paths.length === totals.get(group.repo) ? null : group.paths,
          message: message.trim(),
          repo: group.repo ?? undefined,
          task_id: taskId,
        });
        done.push(nameOf(group.repo));
      } catch (cause) {
        failed.push({ cause, name: nameOf(group.repo) });
      }
    }
    if (failed.length === 0) {
      setMessage("");
      setAmend(false);
      if (done.length > 1) toast.success(`Committed in ${done.join(", ")}`);
    } else if (checked.length === 1) {
      reportGitFailure(amend ? "Could not amend the commit" : "Could not commit", failed[0].cause);
    } else {
      const failures = failed.map((f) => `${f.name}: ${lastLine(f.cause)}`).join("; ");
      const summary = done.length > 0 ? `Committed in ${done.join(", ")}; failed in` : "Failed in";
      toast.error(`${summary} ${failures}`, { duration: 10_000 });
    }
    if (done.length > 0) onCommitted();
    setBusy(false);
  };

  const generateMessage = async () => {
    if (!textGenAgentId || generating) {
      return;
    }
    setGenerating(true);
    try {
      const model = textGenModel ?? undefined;
      const kind = "commit_message";
      const text = spansRepos
        ? await daemon.generateText(taskId, textGenAgentId, kind, model, {
            repos: checked.map((g) => g.repo),
          })
        : target
          ? await daemon.generateText(taskId, textGenAgentId, kind, model, { repo: target })
          : await daemon.generateText(taskId, textGenAgentId, kind, model);
      setMessage(text);
    } catch (e) {
      reportGitFailure("Could not draft a commit message", e);
    } finally {
      setGenerating(false);
    }
  };

  const files = staged.size === 1 ? "1 file" : `${staged.size} files`;
  const commitLabel = spansRepos ? `Commit ${files} · ${checked.length} repos` : `Commit ${files}`;

  return {
    amend,
    amendDisabledReason: spansRepos ? "Amend works on one repository at a time" : undefined,
    busy,
    canCommit,
    commit,
    commitLabel,
    generateMessage,
    generating,
    message,
    setMessage,
    toggleAmend,
  };
}
