import { Check, Circle, Loader2, Minus, X } from "lucide-react";

import { agentDisplayName } from "@/lib/agentNames";
import { cn } from "@/lib/utils";

import type { OrchNodeInfo, OrchNodeStatus } from "../protocol";

const STATUS: Record<OrchNodeStatus, { icon: typeof Check; tone: string; label: string }> = {
  complete: { icon: Check, label: "done", tone: "text-ok" },
  failed: { icon: X, label: "failed", tone: "text-destructive" },
  pending: { icon: Circle, label: "waiting", tone: "text-muted-foreground/60" },
  running: { icon: Loader2, label: "running", tone: "text-primary" },
  skipped: { icon: Minus, label: "skipped", tone: "text-muted-foreground/60" },
};

/**
 * A run's stages as one row of chips, in the order they ran. A stage that has
 * a task opens it, so its agent's transcript is one click from the chat.
 * @param props.nodes The run's stages, from the task's orchestration graph.
 * @param props.onOpenTask Opens a stage's task; without it the chips are plain.
 * @returns The trail, or nothing before the first stage exists.
 */
export function WorkflowStageTrail({
  nodes,
  onOpenTask,
}: {
  nodes: OrchNodeInfo[];
  onOpenTask?: (taskId: string) => void;
}) {
  if (nodes.length === 0) return null;
  return (
    <ol aria-label="Stages" className="mt-1.5 flex flex-wrap items-center gap-1">
      {nodes.map((node, index) => {
        const { icon: Icon, label, tone } = STATUS[node.status];
        const title = `${node.id} · ${agentDisplayName(node.agent)} · ${label}`;
        const body = (
          <>
            <Icon
              aria-hidden
              className={cn("size-3 shrink-0", tone, node.status === "running" && "animate-spin")}
            />
            <span className="truncate">{node.id}</span>
          </>
        );
        const chip =
          "flex h-6 max-w-48 items-center gap-1 rounded-md bg-secondary/60 px-1.5 text-[12px] text-foreground/85";
        return (
          <li key={`${node.id}-${index}`} className="min-w-0">
            {node.taskId && onOpenTask ? (
              <button
                type="button"
                title={title}
                aria-label={title}
                onClick={() => onOpenTask(node.taskId!)}
                className={cn(chip, "hover:bg-secondary")}
              >
                {body}
              </button>
            ) : (
              <span title={title} className={chip}>
                {body}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
