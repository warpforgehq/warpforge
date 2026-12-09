import { Ellipsis } from "lucide-react";

import { AgentLogo } from "@/components/AgentLogo";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useBusy } from "@/hooks/useBusy";
import { agentDisplayName } from "@/lib/agentNames";
import { runsOnLabel, runsOnModel } from "@/lib/keeperRunsOn";
import {
  currentFindings,
  KEEPER_STATUS_META,
  keeperOn,
  keeperPrecision,
  keeperRuns,
  keeperStatus,
  type KeeperStatus,
  latestDraft,
  outdatedRun,
} from "@/lib/keepers";
import { cn } from "@/lib/utils";
import type {
  AgentConfig,
  KeeperDecision as Decision,
  KeeperEntry,
  KeeperTaskState,
} from "@/protocol";
import { Toggle } from "@/views/settings/primitives";

import { KeeperDecision } from "./KeeperDecision";
import { KeeperDraft } from "./KeeperDraft";
import { KeeperFindingRow } from "./KeeperFindingRow";
import { KeeperStrip } from "./KeeperStrip";

export interface KeeperActions {
  onSwitch: (keeperId: string, on: boolean) => Promise<void>;
  onDismiss: (findingId: string, reason: string) => Promise<void>;
  onAccept: (findingId: string) => Promise<void>;
  onSend: (keeperId: string) => Promise<void>;
  onDecide: (
    keeperId: string,
    decision: Decision,
    options?: { rounds?: number; note?: string },
  ) => Promise<void>;
  onOpenFile: (path: string, location?: { line?: number }) => void;
  onEdit: (entry: KeeperEntry) => void;
  onOpenKeeperFile: (keeperId: string) => void;
}

type Dot = "green" | "red" | "checking" | "stale" | "none";

const DOT_CLASS: Record<Dot, string> = {
  checking: "animate-pulse bg-ok/70",
  green: "bg-ok",
  none: "border border-muted-foreground/50",
  red: "bg-destructive",
  stale: "bg-muted-foreground/50",
};

function dotFor(status: KeeperStatus, stale: boolean): Dot {
  if (status === "running" || status === "fixing") return "checking";
  if (stale && status !== "off" && status !== "idle") return "stale";
  if (status === "green" || status === "accepted" || status === "draft") return "green";
  if (status === "findings" || status === "needs_you" || status === "waiting") return "red";
  if (status === "inconclusive") return "stale";
  return "none";
}

/**
 * One keeper on one task: a row with its status dot, name, what it runs on,
 * last runs, menu and switch, then its findings and, when its loop stopped,
 * the owner's choice.
 * @param entry The keeper file, valid.
 * @param state The task's keeper state, if fetched.
 * @param agents The configured agents, for what each keeper runs on.
 * @param actions What the controls call.
 * @returns The card.
 */
export function KeeperCard({
  entry,
  state,
  agents,
  ...actions
}: {
  entry: KeeperEntry;
  state: KeeperTaskState | undefined;
  agents: readonly AgentConfig[];
} & KeeperActions) {
  const definition = entry.definition;
  const on = keeperOn(entry.id, definition, state);
  const runs = keeperRuns(state, entry.id);
  const loop = state?.loops[entry.id];
  const findings = on ? currentFindings(state, runs) : [];
  const status = keeperStatus(on, runs, loop, findings.length, { state });
  const stale = outdatedRun(state, runs);
  const outdated = findings.length > 0 ? stale : null;
  const canSend =
    status !== "fixing" && findings.some((finding) => finding.status === "open" || finding.reply);
  const answered = findings.filter((finding) => finding.reply);
  const [sending, runSend] = useBusy();
  const [accepting, runAcceptAll] = useBusy();
  const acceptAll = () =>
    runAcceptAll(async () => {
      for (const finding of answered) await actions.onAccept(finding.id);
    });
  const send = () => runSend(() => actions.onSend(entry.id));
  const precision = keeperPrecision(state, entry.id);
  const draft = on ? latestDraft(runs) : null;
  const name = definition?.name || entry.id;
  const switchId = `keeper-switch-${entry.id}`;
  const dot = dotFor(status, stale !== null);
  const statusText =
    dot === "stale" && stale
      ? `${KEEPER_STATUS_META[status].label} on an older commit, ${stale.sha}`
      : `${KEEPER_STATUS_META[status].label}${status === "findings" ? ` · ${findings.length}` : ""}`;
  const precisionText = precision
    ? `Precision ${Math.round(precision.ratio * 100)}% of ${precision.sample} resolved`
    : undefined;

  return (
    <article
      aria-label={`${name} keeper`}
      data-status={status}
      className="flex flex-col gap-2 border-b border-border px-4 py-2.5"
    >
      <div className={cn("group flex min-w-0 items-center gap-2", !on && "opacity-50")}>
        <span
          role="img"
          aria-label={statusText}
          title={statusText}
          data-dot={dot}
          className={cn("size-2 shrink-0 rounded-full", DOT_CLASS[dot])}
        />
        <button
          type="button"
          title="Edit keeper"
          aria-label={`Edit ${name} keeper`}
          className="flex min-w-0 flex-1 flex-col gap-1 rounded text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => actions.onEdit(entry)}
        >
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 text-[13px] font-semibold text-foreground">{name}</span>
            {definition && (
              <span
                title={runsOnLabel(definition, agents)}
                className="flex min-w-0 items-center gap-1 self-center text-xs text-muted-foreground"
              >
                {definition.agent ? (
                  <AgentLogo
                    agentId={definition.agent}
                    displayName={agentDisplayName(definition.agent)}
                    className="size-3.5 shrink-0 opacity-80"
                  />
                ) : (
                  <span className="shrink-0">Task&apos;s agent</span>
                )}
                <span className="truncate">{runsOnModel(definition, agents)}</span>
              </span>
            )}
          </span>
          {definition?.description && (
            <span className="block truncate text-xs text-muted-foreground">
              {definition.description}
            </span>
          )}
        </button>
        {canSend && (
          <Button
            size="sm"
            variant="outline"
            className="h-6 shrink-0 bg-secondary px-2 text-xs text-foreground hover:bg-secondary/70"
            disabled={sending}
            onClick={send}
          >
            Send to agent
          </Button>
        )}
        <KeeperStrip
          runs={runs}
          precision={definition?.result === "draft" ? undefined : precisionText}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${name} keeper actions`}
              className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
            >
              <Ellipsis aria-hidden className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => actions.onEdit(entry)}>Edit</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => actions.onOpenKeeperFile(entry.id)}>
              Open file
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Toggle
          id={switchId}
          label={`${name} on this task`}
          checked={on}
          onChange={(next) => actions.onSwitch(entry.id, next)}
        />
      </div>
      <div className="flex flex-col gap-2 empty:hidden pl-4">
        {outdated && (
          <p className="text-xs text-muted-foreground">
            Found on <span className="font-mono">{outdated.sha}</span>, an older commit
            {outdated.ready && (
              <>
                {" "}
                · <span className="font-medium text-foreground">Check before PR</span> checks the
                current one
              </>
            )}
          </p>
        )}
        {status === "waiting" && loop?.reason && (
          <p className="text-xs text-warn">Waiting: {loop.reason}</p>
        )}
        {draft && <KeeperDraft name={name} text={draft} />}
        {status === "needs_you" && loop && (
          <KeeperDecision
            loop={loop}
            onDecide={(decision, options) => actions.onDecide(entry.id, decision, options)}
          />
        )}
        {answered.length > 1 && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={accepting} onClick={acceptAll}>
              Accept all
            </Button>
          </div>
        )}
        {findings.length > 0 && (
          <ul aria-label={`${name} findings`} className="flex flex-col">
            {findings.map((finding) => (
              <KeeperFindingRow
                key={finding.id}
                finding={finding}
                onOpenFile={actions.onOpenFile}
                onDismiss={(reason) => actions.onDismiss(finding.id, reason)}
                onAccept={() => actions.onAccept(finding.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}
