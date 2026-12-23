import { ChevronRight, FileDiff, GitPullRequestDraft, MessageSquare, Repeat } from "lucide-react";
import { Fragment } from "react";

import { agentDisplayName } from "@/lib/agentNames";
import { cn } from "@/lib/utils";

import type { AgentConfig, WorkflowMeta } from "../protocol";
import { AgentLogo } from "./AgentLogo";
import { SmithAvatar } from "./SmithAvatar";
import type { TaskMode } from "./WorkflowPicker";

/**
 * Shows what pressing Start will actually do, as a strip of blocks rather than
 * a paragraph: the mode toggle names the shape of the run, this draws it.
 *
 * Factory is drawn from the selected template's real stages, pinned agents and
 * round limit — never from a canned picture. Agent mode draws one session:
 * whether it delegates is the agent's call at runtime, not a pre-flight plan.
 *
 * Every mode draws a single row of equal-height blocks. That is a layout
 * constraint, not a coincidence: the preview sits under a vertically centred
 * column, so a mode whose diagram is two rows tall would shove the composer up
 * the screen the moment you switch tabs.
 */
export function RunPreview({
  agent,
  agents,
  mode,
  workflow,
  deliver = false,
  canDelegate = true,
  smith,
}: {
  agent: string;
  agents: AgentConfig[];
  mode: TaskMode;
  workflow: WorkflowMeta | null;
  /** Factory mode opens a draft PR when the run succeeds. */
  deliver?: boolean;
  /** A chat has no project to delegate work in. */
  canDelegate?: boolean;
  /** The Smith the session runs as, in place of the agent's name and logo. */
  smith?: { id: string; name: string; color?: number };
}) {
  const agentName =
    smith?.name ?? agentDisplayName(agent, agents.find((a) => a.id === agent)?.displayName);
  const leadIcon = smith ? (
    <SmithAvatar smith={smith} size="size-4" className="[&>span]:text-[9px]" />
  ) : null;
  const logo = (id: string) => (
    <AgentLogo
      agentId={id}
      displayName={agentDisplayName(id, agents.find((a) => a.id === id)?.displayName)}
      className="size-4 shrink-0"
    />
  );

  if (mode === "factory") {
    if (!workflow) return null;
    const stages = parseStages(workflow.stages ?? []);
    if (stages.length === 0) return null;
    const rounds = workflow.maxRounds ?? 0;
    const pinned = workflow.stageAgents ?? [];
    return (
      <Preview
        note={
          "Stages without an agent of their own run on " +
          agentName +
          (deliver
            ? ". When it succeeds, Warpforge opens a draft PR."
            : ". Warpforge commits nothing; you review the change.")
        }
      >
        {stages.map((stage, index) => {
          const next = stages[index + 1];
          const loop = stage.kind === "review" && next?.kind === "fix";
          return (
            <Fragment key={stage.kind}>
              <Node
                icon={logo(pinned[index] ?? agent)}
                title={STAGE_COPY[stage.kind]?.title ?? stage.kind}
                caption={
                  stage.count > 1
                    ? stage.count + " reviewers in parallel"
                    : (STAGE_COPY[stage.kind]?.caption ?? "stage " + (index + 1))
                }
              />
              {next && <Arrow loop={loop} label={loop && rounds > 0 ? "×" + rounds : undefined} />}
            </Fragment>
          );
        })}
        {deliver && (
          <>
            <Arrow />
            <Node
              icon={
                <GitPullRequestDraft
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
              }
              title="Draft PR"
              caption="ready for your review"
            />
          </>
        )}
      </Preview>
    );
  }

  return (
    <Preview
      note={
        canDelegate
          ? "One session. It delegates or starts a review workflow only when that helps. Ask for a second opinion any time."
          : "The agent works alone here. Ask for a second opinion any time."
      }
    >
      <Node
        icon={<MessageSquare aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        title="Your prompt"
        caption="plus any files you @mention"
      />
      <Arrow />
      <Node
        icon={leadIcon ?? logo(agent)}
        title={agentName}
        caption="works until the task is done"
      />
      <Arrow />
      <Node
        icon={<FileDiff aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        title="Changes to review"
        caption="staged in the task's Changes rail"
      />
    </Preview>
  );
}

/** `review×2` carries the reviewer count the daemon resolved from the YAML. */
function parseStages(stages: string[]): { kind: string; count: number }[] {
  return stages.map((stage) => {
    const [kind, count] = stage.split("×");
    return { count: Number(count) || 1, kind };
  });
}

const STAGE_COPY: Record<string, { title: string; caption: string }> = {
  fix: { caption: "applies the findings", title: "Fix" },
  implement: { caption: "writes the code", title: "Implement" },
  plan: { caption: "writes the plan first", title: "Plan" },
  review: { caption: "checks the diff", title: "Review" },
  verify: { caption: "tests the running app", title: "Verify in browser" },
};

function Preview({ children, note }: { children: React.ReactNode; note: string }) {
  return (
    <section aria-label="Run preview" className="flex flex-col gap-2">
      <div className="flex items-stretch gap-1.5">{children}</div>
      <p className="text-[11px] text-muted-foreground">{note}</p>
    </section>
  );
}

function Node({ caption, icon, title }: { caption: string; icon: React.ReactNode; title: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg bg-card px-3 py-2">
      <span className="flex items-center gap-1.5">
        {icon}
        <span className="truncate text-[13px] font-medium text-foreground">{title}</span>
      </span>
      <span className="truncate pl-[22px] text-[11px] text-muted-foreground">{caption}</span>
    </div>
  );
}

function Arrow({ label, loop = false }: { label?: string; loop?: boolean }) {
  const Icon = loop ? Repeat : ChevronRight;
  return (
    <span className="flex shrink-0 flex-col items-center justify-center gap-0.5 self-center text-muted-foreground">
      <Icon aria-hidden className={cn("size-3.5", loop && "text-primary")} />
      {label && <span className="tnum text-[11px] leading-none text-primary">{label}</span>}
    </span>
  );
}
