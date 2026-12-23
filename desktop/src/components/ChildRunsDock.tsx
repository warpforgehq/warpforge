import { ChevronRight, GitPullRequestDraft, Workflow } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { isFactoryTask } from "@/lib/factory";
import { cn } from "@/lib/utils";
import { workflowStageLabel } from "@/lib/workflow";

import { daemon } from "../daemon";
import type { TaskInfo, WorkflowWaiting } from "../protocol";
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

type DockProps = {
  runs: TaskInfo[];
  onOpenTask: (taskId: string) => void;
};

/**
 * The runs a conversation started, docked above its composer. Keep disclosure
 * state scoped to this conversation even when the chat is reused.
 * @param props.runs The runs, from `childRunsOf`.
 * @param props.onOpenTask Opens a run's task or one of its stages.
 * @returns The dock, or nothing without runs.
 */
export function ChildRunsDock(props: DockProps) {
  if (props.runs.length === 0) return null;
  return <RunsPanel key={props.runs[0].parentTaskId} {...props} />;
}

function runState(run: TaskInfo) {
  const stage = run.workflowRun?.stage;
  if (run.status === "interrupted") return "stopped";
  if (stage === "failed" || stage === "done") return stage;
  if (run.workflowRun?.waiting?.kind === "paused") return "paused";
  if (run.workflowRun?.waiting) return "need input";
  if (run.status === "blocked" || run.status === "queued") return run.status;
  return "active";
}

function RunsPanel({ runs, onOpenTask }: DockProps) {
  const panelId = useId();
  // Remember which requests the user explicitly folded. A new one must be visible.
  const [choice, setChoice] = useState<"auto" | "open" | Set<string>>("auto");
  const counts = {
    "need input": 0,
    blocked: 0,
    paused: 0,
    active: 0,
    queued: 0,
    done: 0,
    stopped: 0,
    failed: 0,
  };
  const requests: string[] = [];
  for (const run of runs) {
    counts[runState(run)]++;
    const wait = run.workflowRun?.waiting;
    if (wait && wait.kind !== "paused") {
      requests.push(`${run.id}:${wait.barrierId ?? `${wait.kind}:${wait.question ?? ""}`}`);
    }
  }
  const finished = counts.done + counts.failed + counts.stopped === runs.length;
  const open =
    choice === "auto" ? !finished : choice === "open" || requests.some((id) => !choice.has(id));

  return (
    <section aria-label="Runs started here" className="mt-1.5 flex shrink-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setChoice(open ? new Set(requests) : "open")}
        className="mx-3 flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-secondary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-200 ease-[var(--ease-out)] motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span className="shrink-0 font-medium text-foreground">
          {runs.length} {runs.length === 1 ? "run" : "runs"}
        </span>
        <span className="truncate">
          {Object.entries(counts).map(
            ([state, count]) =>
              count > 0 && (
                <span
                  key={state}
                  className={cn(["need input", "failed", "blocked"].includes(state) && "text-warn")}
                >
                  {" · "}
                  {runs.length > 1 && `${count} `}
                  {state === "need input" && count === 1 ? "needs input" : state}
                </span>
              ),
          )}
        </span>
      </button>
      <div
        id={panelId}
        inert={!open}
        aria-hidden={!open}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease-out)] motion-reduce:transition-opacity",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="max-h-[calc(35vh-1.75rem)] overflow-y-auto">
            {runs.map((run) => (
              <ChildRun key={run.id} run={run} onOpenTask={onOpenTask} />
            ))}
          </div>
        </div>
      </div>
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
            · {run.status === "interrupted" ? "stopped" : workflowStageLabel(ended)}
          </span>
        )}
        <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {factory && <FactoryStrip task={run} />}
      {run.workflowRun && !ended && (
        <WorkflowControls task={run} onOpenTask={onOpenTask} inParentChat />
      )}
      {run.workflowRun?.waiting?.kind === "question" && (
        <StageQuestion
          key={run.workflowRun.waiting.barrierId}
          run={run}
          waiting={run.workflowRun.waiting}
        />
      )}
    </div>
  );
}

/** A stage's question, answered here instead of in the run's own task. */
function StageQuestion({ run, waiting }: { run: TaskInfo; waiting: WorkflowWaiting }) {
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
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
