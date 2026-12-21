import { ChevronRight, GitPullRequestDraft, Workflow } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { isFactoryTask } from "@/lib/factory";
import { cn } from "@/lib/utils";
import { workflowStageLabel } from "@/lib/workflow";

import { daemon } from "../daemon";
import type { TaskInfo } from "../protocol";
import { FactoryStrip } from "./FactoryStrip";
import { WorkflowControls } from "./WorkflowControls";

/**
 * The workflows and Factory runs a task started.
 * @param tasks Every task the client knows.
 * @param taskId The task that may have started them.
 * @returns Its unarchived children that run a workflow or wait in the Factory.
 */
export function childRunsOf(tasks: TaskInfo[], taskId: string): TaskInfo[] {
  return tasks.filter(
    (child) =>
      child.parentTaskId === taskId &&
      child.status !== "done" &&
      (child.workflowRun != null || isFactoryTask(child)),
  );
}

/**
 * The runs a conversation started, docked above its composer: each run's
 * stages and controls stay in the chat that asked for them, and an ended run
 * folds to one line that opens its task.
 * @param props.runs The runs, from `childRunsOf`.
 * @param props.onOpenTask Opens a run's task or one of its stages.
 * @returns The dock, or nothing without runs.
 */
export function ChildRunsDock({
  runs,
  onOpenTask,
}: {
  runs: TaskInfo[];
  onOpenTask: (taskId: string) => void;
}) {
  if (runs.length === 0) return null;
  return (
    <section
      aria-label="Runs started here"
      className="max-h-[35vh] shrink-0 overflow-y-auto border-t border-rule"
    >
      {runs.map((run) => (
        <ChildRun key={run.id} run={run} onOpenTask={onOpenTask} />
      ))}
    </section>
  );
}

function ChildRun({ run, onOpenTask }: { run: TaskInfo; onOpenTask: (taskId: string) => void }) {
  const stage = run.workflowRun?.stage;
  const ended = stage === "done" || stage === "failed" ? stage : null;
  const factory = isFactoryTask(run);
  const Icon = factory ? GitPullRequestDraft : Workflow;
  return (
    <div className="px-3 pt-2 [&>div]:border-t-0 [&>div]:px-0">
      <button
        type="button"
        onClick={() => onOpenTask(run.id)}
        className="flex w-full min-w-0 items-center gap-1.5 text-left text-[13px] hover:text-foreground"
        title="Open the run's task to follow up there"
      >
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium text-foreground">
          {run.title || run.prompt}
        </span>
        {ended && (
          <span
            className={cn("shrink-0", ended === "failed" ? "text-warn" : "text-muted-foreground")}
          >
            · {workflowStageLabel(ended)}
          </span>
        )}
        <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {factory && <FactoryStrip task={run} />}
      {run.workflowRun && !ended && (
        <WorkflowControls task={run} onOpenTask={onOpenTask} inParentChat />
      )}
      {run.workflowRun?.waiting?.kind === "question" && (
        <StageQuestion key={run.workflowRun.waiting.barrierId} run={run} />
      )}
    </div>
  );
}

/** A stage's question, answered here instead of in the run's own task. */
function StageQuestion({ run }: { run: TaskInfo }) {
  const waiting = run.workflowRun?.waiting;
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
  if (!waiting) return null;
  const submit = async () => {
    const text = answer.trim();
    if (!text) return;
    setSending(true);
    try {
      await daemon.workflowReply(run.id, text, waiting.barrierId ?? undefined);
      setAnswer("");
    } catch (error) {
      toast.error("Could not answer the stage", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className="flex items-start gap-2 pb-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="min-w-0 flex-1 text-[13px]">
        <span className="block text-muted-foreground">{waiting.question}</span>
        <input
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
          placeholder="Answer the stage's question…"
          aria-label={`Answer: ${waiting.question ?? "the stage's question"}`}
          className="mt-1 h-8 w-full rounded-md bg-secondary/60 px-2 text-[13px] placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
      </label>
      <Button type="submit" size="sm" className="mt-5 h-8" disabled={sending || !answer.trim()}>
        Answer
      </Button>
    </form>
  );
}
