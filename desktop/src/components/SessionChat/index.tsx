import { LegendList } from "@legendapp/list/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { ContinueSessionDialog } from "@/components/ContinueSessionDialog";
import type { FileOpenHandler } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFactoryEntry } from "@/hooks/useRunner";
import { useSessionHistory } from "@/hooks/useSessionHistory";
import { isDesktopShell } from "@/lib/dictation";
import type { SessionActivity } from "@/lib/sessionActivity";
import { pendingPermission } from "@/lib/sessionPermissions";
import {
  activityOpenState,
  automaticFoldAnchor,
  deriveTranscriptRows,
  hasReconnectingTransient,
  type TranscriptListRow,
  transcriptRowsAreEqual,
} from "@/lib/sessionStream";
import { activeThinkingIndex } from "@/lib/sessionThinking";
import { latestContextUsage } from "@/lib/sessionUsage";
import { droppedFromFront } from "@/lib/transcriptKeys";

import { daemon } from "../../daemon";
import { useWorkflowSend } from "../../hooks/useWorkflowSend";
import { isFactoryTask } from "../../lib/factory";
import type {
  AgentConfig,
  CommandInfo,
  EditHunk,
  GitBranchList,
  ProjectFile,
  PromptSubmission,
  SessionUpdate,
  TaskInfo,
} from "../../protocol";
import { daemonQuery } from "../../query";
import { AgentActivityIndicator } from "../AgentActivityIndicator";
import { AgentConfigBar } from "../AgentConfigBar";
import { ChildRunsDock } from "../ChildRunsDock";
import type { ComposerHandle } from "../Composer";
import { Composer } from "../Composer";
import { FactoryStrip } from "../FactoryStrip";
import { WorkflowControls } from "../WorkflowControls";
import { CheckoutRecovery } from "./CheckoutRecovery";
import {
  CHAT_DRAW_DISTANCE_PX,
  CHAT_ESTIMATED_ROW_PX,
  CHAT_LIST_EMPTY,
  CHAT_LIST_FOOTER,
  CHAT_LIST_HEADER,
  CHAT_MAINTAIN_SCROLL_AT_END,
  CHAT_MAINTAIN_SCROLL_AT_END_THRESHOLD,
} from "./constants";
import { QueuedPromptsBar } from "./QueuedPromptsBar";
import { renderTranscriptItem, transcriptRowKey, transcriptRowType } from "./TranscriptList";
import { TranscriptRowContext, type TranscriptRowContextValue } from "./TranscriptRow";
import { TranscriptSkeleton } from "./TranscriptSkeleton";
import { useStableResolved } from "./useStableResolved";
import { useTranscriptFollow } from "./useTranscriptFollow";

export interface SessionChatProps {
  activity: SessionActivity | null;
  active: boolean;
  commands: CommandInfo[];
  composerRef: React.Ref<ComposerHandle>;
  files: ProjectFile[];
  filesLoading: boolean;
  imageSupported: boolean;
  onOpenFile: FileOpenHandler;
  onOpenFileDiff: (path: string, hunks?: EditHunk[]) => void;
  resolveFilePath: (value: string) => string | null;
  task: TaskInfo;
  updates: SessionUpdate[];
  agents: AgentConfig[];
  onOpenTask: (id: string) => void;
  /**
   * Render the transcript without the composer. Used where a *different*
   * task's session is on show — the Pipeline surface watching a child agent —
   * so the reader can see what it is doing without being offered a reply box
   * that would steer a session they are not in.
   */
  readOnly?: boolean;
  /** The workflows and Factory runs this task started, shown above the composer. */
  childRuns?: TaskInfo[];
}

export function SessionChat({
  activity,
  active,
  commands,
  composerRef,
  files,
  filesLoading,
  imageSupported,
  onOpenFile,
  onOpenFileDiff,
  resolveFilePath,
  task,
  updates,
  agents,
  onOpenTask,
  readOnly = false,
  childRuns,
}: SessionChatProps) {
  // The transcript is fetched per task on open and the list mounts only once
  // it has resolved in full — a mounted transcript is only ever appended to
  // (docs/adr/0005).
  const branch = useQuery({
    enabled: isDesktopShell() && !!task.project && active && !readOnly,
    queryFn: daemonQuery<GitBranchList>("git.branches", { task_id: task.id }),
    queryKey: ["branches", task.id],
  }).data?.current;
  const historyResolved = useSessionHistory(task.id);
  const merged = updates;
  const contextUsage = useMemo(() => latestContextUsage(updates), [updates]);
  const thinkingIndex = useMemo(() => {
    if (activeThinkingIndex(updates, task.status) === null) return null;
    for (let index = merged.length - 1; index >= 0; index--) {
      if (merged[index].kind === "agent_thought") return index;
    }
    return null;
  }, [merged, task.status, updates]);
  const streamingTextIndex = useMemo(() => {
    if (task.status !== "running") return null;
    for (let index = merged.length - 1; index >= 0; index -= 1) {
      const kind = merged[index].kind;
      if (kind === "usage" || kind === "available_commands" || kind === "prompt_capabilities") {
        continue;
      }
      return kind === "agent_text" ? index : null;
    }
    return null;
  }, [merged, task.status]);
  // A call left pending by a killed session is history: only a session that is
  // actually working keeps its groups pulsing and its prompts answerable.
  const sessionLive = task.status === "running" || task.status === "queued";
  const resolved = useStableResolved(updates, sessionLive);
  // Which message the developer asked to continue from, and with what. The
  // dialog it opens decides how much of the conversation travels.
  const [branchRequest, setBranchRequest] = useState<{
    agent: string;
    throughIndex: number;
  } | null>(null);
  const requestBranch = useCallback((agent: string, throughIndex: number) => {
    setBranchRequest({ agent, throughIndex });
  }, []);
  const [workGroupOverrides, setWorkGroupOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const disclosureAnchorKey = useRef<string | null>(null);
  const [disclosureSettling, setDisclosureSettling] = useState(false);
  const disclosureFrames = useRef<number[]>([]);
  const suspendForDisclosure = useCallback((anchorKey: string) => {
    disclosureAnchorKey.current = anchorKey;
    setDisclosureSettling(true);
    // Cancel any in-flight settle from a prior rapid toggle before starting a
    // new one; otherwise an old frame's clear wins and the new toggle settles
    // early, re-enabling end-pin while content is still resizing.
    disclosureFrames.current.forEach(cancelAnimationFrame);
    disclosureFrames.current = [
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          disclosureAnchorKey.current = null;
          setDisclosureSettling(false);
          disclosureFrames.current = [];
        });
      }),
    ];
  }, []);
  useEffect(() => {
    return () => disclosureFrames.current.forEach(cancelAnimationFrame);
  }, []);
  const toggleWorkGroup = useCallback(
    (id: string, open: boolean) => {
      // Anchor compensation to the toggled row's own id so the trigger stays
      // under the pointer instead of the viewport chasing the end. The group
      // row's id is `activity:${groupId}` (sessionStream.ts), and
      // `shouldRestorePosition` compares against row.id.
      suspendForDisclosure(`activity:${id}`);
      setWorkGroupOverrides((current) => {
        const next = new Map(current);
        next.set(id, open);
        return next;
      });
    },
    [suspendForDisclosure],
  );
  // Only the session's current request may hold a group open: the per-call
  // flags outlive abandoned requests, and those groups must stay foldable.
  const pendingRequestId = pendingPermission(merged)?.request_id ?? null;
  // The session cap drops updates from the front; index keys must not shift
  // with it, or every row reads as new to the list and is re-estimated.
  const [trimmed, setTrimmed] = useState({ updates: merged, keyBase: 0 });
  const keyBase = trimmed.keyBase + droppedFromFront(trimmed.updates, merged);
  if (trimmed.updates !== merged) setTrimmed({ updates: merged, keyBase });
  const transcriptRows = useMemo(
    () =>
      deriveTranscriptRows(
        merged,
        workGroupOverrides,
        thinkingIndex,
        streamingTextIndex,
        sessionLive,
        pendingRequestId,
        keyBase,
      ),
    [
      keyBase,
      merged,
      pendingRequestId,
      sessionLive,
      streamingTextIndex,
      thinkingIndex,
      workGroupOverrides,
    ],
  );
  // A live group folds itself once its turn settles. That is a disclosure the
  // user never triggered, so it misses the anchor a manual toggle sets and the
  // list yanks the scroll. Detect it before the list sees the new rows, hold
  // `settling` for that commit, then clear the anchor after the fold measures.
  const previousOpenRef = useRef<Map<string, boolean>>(new Map());
  const [, settleTick] = useReducer((n: number) => n + 1, 0);
  const autoFoldAnchor = automaticFoldAnchor(
    previousOpenRef.current,
    transcriptRows,
    workGroupOverrides,
  );
  if (autoFoldAnchor) disclosureAnchorKey.current = autoFoldAnchor;
  const settling = disclosureSettling || autoFoldAnchor !== null;
  useEffect(() => {
    previousOpenRef.current = activityOpenState(transcriptRows);
    if (autoFoldAnchor === null) return;
    const frames = [
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          disclosureAnchorKey.current = null;
          settleTick();
        });
      }),
    ];
    return () => frames.forEach(cancelAnimationFrame);
  }, [autoFoldAnchor, settleTick, transcriptRows]);
  const rowContext = useMemo<TranscriptRowContextValue>(
    () => ({
      agents,
      onOpenFile,
      onOpenFileDiff,
      onOpenTask,
      onRequestBranch: requestBranch,
      onToggleWorkGroup: toggleWorkGroup,
      project: task.project,
      resolveFilePath,
      resolved,
      taskId: task.id,
    }),
    [
      agents,
      requestBranch,
      onOpenFile,
      onOpenFileDiff,
      onOpenTask,
      resolveFilePath,
      resolved,
      task.id,
      task.project,
      toggleWorkGroup,
    ],
  );
  const {
    listRef,
    following,
    maintainVisibleContentPosition,
    onTranscriptScroll,
    onWheelCapture,
    onTouchStartCapture,
    onTouchMoveCapture,
    pauseFollowingOnNavigationKey,
    resumeLatest,
  } = useTranscriptFollow({
    active,
    taskId: task.id,
    disclosureSettling: settling,
    disclosureAnchorKey,
  });

  const workflow = useWorkflowSend(task);
  const { entry } = useFactoryEntry(task);
  const delivering = entry?.state === "delivering";

  const onSend = useCallback(
    async (submission: PromptSubmission) => {
      resumeLatest();
      if (await workflow.send(submission)) return;
      await daemon.request("session.prompt", { task_id: task.id, ...submission });
    },
    [resumeLatest, task.id, workflow],
  );

  const onCancel = useCallback(async () => {
    await daemon.request("task.cancel", { task_id: task.id });
  }, [task.id]);

  const isRunning = task.status === "running" || task.status === "queued";

  return (
    <>
      {branchRequest && (
        <ContinueSessionDialog
          open
          onOpenChange={(next) => {
            if (!next) setBranchRequest(null);
          }}
          task={task}
          updates={merged}
          throughIndex={branchRequest.throughIndex}
          targetAgent={branchRequest.agent}
          onOpenTask={onOpenTask}
        />
      )}
      <div className="relative min-h-0 flex-1">
        <TranscriptRowContext.Provider value={rowContext}>
          {historyResolved ? (
            <LegendList<TranscriptListRow>
              ref={listRef}
              data={transcriptRows}
              keyExtractor={transcriptRowKey}
              getItemType={transcriptRowType}
              itemsAreEqual={transcriptRowsAreEqual}
              renderItem={renderTranscriptItem}
              recycleItems
              drawDistance={CHAT_DRAW_DISTANCE_PX}
              estimatedItemSize={CHAT_ESTIMATED_ROW_PX}
              initialScrollAtEnd
              maintainScrollAtEnd={following && !settling ? CHAT_MAINTAIN_SCROLL_AT_END : false}
              maintainScrollAtEndThreshold={CHAT_MAINTAIN_SCROLL_AT_END_THRESHOLD}
              maintainVisibleContentPosition={maintainVisibleContentPosition}
              onScroll={onTranscriptScroll}
              onWheelCapture={onWheelCapture}
              onTouchStartCapture={onTouchStartCapture}
              onTouchMoveCapture={onTouchMoveCapture}
              onKeyDown={pauseFollowingOnNavigationKey}
              tabIndex={0}
              className="scrollbar-gutter-both h-full min-w-0 overflow-x-hidden overscroll-y-contain px-3 text-sm [overflow-anchor:none]"
              ListHeaderComponent={CHAT_LIST_HEADER}
              ListFooterComponent={CHAT_LIST_FOOTER}
              ListEmptyComponent={CHAT_LIST_EMPTY}
            />
          ) : (
            <TranscriptSkeleton />
          )}
        </TranscriptRowContext.Provider>
        {!following && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="absolute bottom-3 right-2 z-20 size-9 rounded-full bg-background text-muted-foreground shadow-sm hover:text-foreground"
                aria-label="Scroll to latest message"
                onClick={resumeLatest}
              >
                <ArrowDown className="size-4" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">Latest message</TooltipContent>
          </Tooltip>
        )}
      </div>
      {hasReconnectingTransient(updates) && (
        <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
          <span className="size-3 animate-spin rounded-full border border-muted-foreground border-t-transparent" />
          Reconnecting to the saved agent session…
        </div>
      )}
      {/* No bottom padding on the activity line: the composer's own `py-2` is
          the gap. Stacking both put 14px between the status line and the box
          it describes. */}
      {activity && (
        <div className="shrink-0 px-3 pb-0 pt-1.5">
          <AgentActivityIndicator activity={activity} compact />
        </div>
      )}
      {!readOnly && <QueuedPromptsBar taskId={task.id} queued={task.queuedPrompts ?? []} />}
      {isFactoryTask(task) && !readOnly && <FactoryStrip task={task} />}
      {!readOnly && task.status === "blocked" && task.blockedKind === "checkout_held" && (
        <CheckoutRecovery key={task.id} project={task.project} reason={task.blockedReason} />
      )}
      {!readOnly && childRuns && <ChildRunsDock runs={childRuns} onOpenTask={onOpenTask} />}
      {task.workflowRun && !readOnly && <WorkflowControls task={task} onOpenTask={onOpenTask} />}
      {!readOnly && (
        <div>
          <Composer
            // One left edge down the whole column: the header title, every
            // message and the composer share the same inset. With no frame around
            // the conversation, three different insets is what read as slop.
            className="px-3"
            key={task.id}
            draftKey={task.id}
            ref={composerRef}
            voice={active ? { project: task.project, branch } : undefined}
            commands={commands}
            contextUsage={contextUsage}
            files={files}
            filesLoading={filesLoading}
            imageSupported={imageSupported}
            disabled={task.status === "done" || workflow.disabled || delivering}
            onSend={onSend}
            onCancel={isRunning && !workflow.isWorkflow ? onCancel : undefined}
            placeholder={
              delivering
                ? "You can follow up once Factory finishes opening the pull request."
                : (workflow.placeholder ?? "Steer this session...")
            }
            toolbar={
              task.configOptions && task.configOptions.length > 0 ? (
                <AgentConfigBar
                  taskId={task.id}
                  agentId={task.agent}
                  options={task.configOptions}
                />
              ) : undefined
            }
          />
        </div>
      )}
    </>
  );
}
