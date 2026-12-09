import { ChevronDown, GitCommitVertical } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { DraftButton } from "./DraftButton";

interface CommitBoxProps {
  commitExpanded: boolean;
  setCommitExpanded: (v: boolean) => void;
  stagedSize: number;
  message: string;
  setMessage: (v: string) => void;
  amend: boolean;
  /** Set when amend is unavailable; shown as the checkbox's tooltip. */
  amendDisabledReason?: string;
  setAmend: (v: boolean) => void;
  busy: boolean;
  generating: boolean;
  canCommit: boolean;
  /** The commit button's text, e.g. "Commit 3 files · 2 repos". */
  commitLabel: string;
  onCommit: () => void;
  onGenerate: () => void;
}

export function CommitBox({
  commitExpanded,
  setCommitExpanded,
  stagedSize,
  message,
  setMessage,
  amend,
  amendDisabledReason,
  setAmend,
  busy,
  generating,
  canCommit,
  commitLabel,
  onCommit,
  onGenerate,
}: CommitBoxProps) {
  return (
    <div className="flex flex-col gap-2 border-t border-rule bg-background/30 p-2.5">
      {commitExpanded ? (
        <>
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <span className="tnum">{stagedSize} selected</span>
            <button
              type="button"
              className="ml-auto rounded p-1 hover:bg-secondary hover:text-foreground"
              aria-label="Collapse commit form"
              onClick={() => setCommitExpanded(false)}
            >
              <ChevronDown className="size-3.5" />
            </button>
          </div>
          <div className="relative">
            <textarea
              autoFocus
              aria-label="Commit message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Commit message"
              rows={3}
              className="bg-deep-surface min-h-20 w-full resize-none rounded-md py-1.5 pl-2 pr-9 text-[13px] outline-none placeholder:text-muted-foreground/80 focus:ring-1 focus:ring-ring"
            />
            <DraftButton
              className="absolute bottom-1.5 right-1.5"
              label="Draft commit message"
              hint="Draft a commit message from the staged diff"
              busy={generating}
              disabled={busy}
              onDraft={onGenerate}
            />
          </div>
          <div className="flex items-center gap-2">
            <label
              title={amendDisabledReason}
              className={cn(
                "flex items-center gap-1 text-[13px] text-muted-foreground",
                amendDisabledReason ? "cursor-not-allowed opacity-50" : "cursor-pointer",
              )}
            >
              <input
                type="checkbox"
                checked={amend}
                disabled={Boolean(amendDisabledReason)}
                onChange={(e) => setAmend(e.target.checked)}
                className="size-3 accent-primary"
              />
              amend
            </label>
            <Button
              type="button"
              size="sm"
              className="ml-auto h-7"
              disabled={!canCommit}
              onClick={onCommit}
            >
              <GitCommitVertical className="size-3.5" />
              {busy ? "…" : amend ? "Amend" : commitLabel}
            </Button>
          </div>
        </>
      ) : (
        // The strip is the button. An outlined button inset inside a bordered
        // footer drew the same edge twice, for a target that already spans the
        // rail's full width.
        <button
          type="button"
          className="-m-2.5 flex items-center gap-1.5 p-2.5 text-left text-[13px] transition-colors hover:bg-secondary/50 disabled:pointer-events-none disabled:opacity-50"
          disabled={stagedSize === 0}
          onClick={() => setCommitExpanded(true)}
        >
          <GitCommitVertical className="size-3.5 shrink-0" />
          Commit…
          <span className="tnum ml-auto text-[11px] text-muted-foreground">
            {stagedSize} selected
          </span>
        </button>
      )}
    </div>
  );
}
