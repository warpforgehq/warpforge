import { useQuery } from "@tanstack/react-query";
import { GitBranch, Share2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useStartInFactory } from "@/hooks/useRunner";
import { configRole } from "@/lib/configRole";
import { cn } from "@/lib/utils";
import { worktreeBaseBranch } from "@/lib/worktreeBase";

import { AgentConfigBar } from "../../components/AgentConfigBar";
import type { ComposerHandle } from "../../components/Composer";
import { Composer } from "../../components/Composer";
import { RunPreview } from "../../components/RunPreview";
import { type TaskMode, WorkflowPicker } from "../../components/TaskComposeBar";
import type {
  CheckoutTarget,
  GitBranchList,
  ProjectFile,
  Snapshot,
  WorktreeBase,
} from "../../protocol";
import { daemonQuery } from "../../query";
import { scopeProjects, useUi } from "../../store/ui";
import { AdvisorPicker } from "./AdvisorPicker";
import { BasePicker } from "./BasePicker";
import { ChipDivider, HarnessChip, SmithLockedChips, ToggleChip } from "./chips";
import { ComposerHeading } from "./ComposerHeading";
import { FactoryItems, type FactorySeed } from "./FactoryItems";
import { FactoryLocationNote, FactoryOptions } from "./FactoryOptions";
import { ModeSelector } from "./ModeSelector";
import { StartBranchPicker, startBranchLabel } from "./StartBranchPicker";
import { useAdvisorPick } from "./useAdvisorPick";
import { useFactoryOptions } from "./useFactoryOptions";
import { useSmithStart } from "./useSmithStart";
import { splitConfigPicks, useTaskCreation } from "./useTaskCreation";
import { useTaskSelection } from "./useTaskSelection";
import { CHAT_LINE, worktreeLine } from "./workspaceLine";

export type { FactorySeed } from "./FactoryItems";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  snapshot: Snapshot;
  defaultProject: string | null;
  initialPrompt?: string;
  /** Backlog item this task is being started from, if any. The created task is
   *  linked to it so the board can show (and reopen) the run it produced. */
  backlogItemId?: string | null;
  /** The mode the surface opens in. */
  initialMode?: TaskMode;
  /** Several backlog items to start in Factory at once, instead of a prompt. */
  factorySeed?: FactorySeed | null;
  /** Called with the new task's id once it is created. */
  onCreated?: (taskId: string) => void;
  /** Opens Add project from the project picker. */
  onAddProject?: () => void;
  /** A project just added from here; the composer switches to it. */
  addedProject?: string | null;
  /** Set to a new object on each request to switch to No project. */
  noProjectRequest?: object | null;
}

/**
 * New-task composer: the screen the app launches on, mounted in the main area
 * beside the sidebar. It has no close control; sending the first prompt
 * creates the task and leaves it, and so does navigating from the sidebar.
 */
export default function NewTaskDialog({
  open,
  onOpenChange,
  snapshot,
  defaultProject,
  initialPrompt,
  backlogItemId,
  initialMode,
  factorySeed,
  onCreated,
  onAddProject,
  addedProject,
  noProjectRequest,
}: Props) {
  const panelScope = useUi((state) => state.panelScope);
  const selectedProjectId = useUi((state) => state.selectedProjectId);
  const scoped = scopeProjects(panelScope, snapshot.spaces ?? []);
  const scopeDefault =
    scoped && scoped.length > 0
      ? selectedProjectId && scoped.includes(selectedProjectId)
        ? selectedProjectId
        : scoped[0]!
      : null;
  const pickable =
    scoped && (!defaultProject || scoped.includes(defaultProject))
      ? snapshot.projects.filter((candidate) => scoped.includes(candidate.name))
      : snapshot.projects;
  const {
    agent,
    agentChoices,
    agentOptions,
    changeAgent,
    changeMode,
    changeProject,
    changeSmith,
    changeWorkflow,
    chat,
    chooseNoProject,
    configPicks,
    currentAgent,
    ejectWorkflow,
    factorySettings,
    hasValidWorkflows,
    mode,
    probeLoading,
    project,
    projectSmiths,
    selectedWorkflow,
    setConfigPicks,
    smith,
    workflow,
    workflows,
  } = useTaskSelection({
    defaultProject: defaultProject ?? scopeDefault,
    initialMode: factorySeed ? "factory" : initialMode,
    snapshot,
  });
  const factory = useFactoryOptions({
    onWorkflow: changeWorkflow,
    project,
    selected: selectedWorkflow,
    settings: factorySettings,
    workflows,
  });
  const factoryItems = factorySeed?.items ?? [];
  const startMany = useStartInFactory(project);
  const inFactory = mode === "factory";

  const advisor = useAdvisorPick(agentChoices, agent);
  const [dictationPending, setDictationPending] = useState(false);
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const useWorktree = useUi((s) => s.newTaskWorktree);
  const setUseWorktree = useUi((s) => s.setNewTaskWorktree);
  const [worktreeBase, setWorktreeBase] = useState<WorktreeBase | null>(null);
  const [startBranch, setStartBranch] = useState<CheckoutTarget | null>(null);
  const composerRef = useRef<ComposerHandle>(null);

  useEffect(() => {
    if (addedProject) changeProject(addedProject);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when a project is added
  }, [addedProject]);

  useEffect(() => {
    if (noProjectRequest) chooseNoProject();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on each request
  }, [noProjectRequest]);

  // A base or branch names a branch of one repo; it means nothing in another project.
  useEffect(() => {
    setWorktreeBase(null);
    setStartBranch(null);
  }, [project]);

  const branchQuery = useQuery({
    enabled: open && !!project,
    queryFn: daemonQuery<GitBranchList>("git.branches", { project }),
    queryKey: ["branches", "project", project],
  });
  const isolated = inFactory ? factory.resolved === "worktree" : useWorktree && !chat;
  const picksBase = isolated && !(inFactory && factory.deliver);
  const picksStart = !isolated && !inFactory && !chat && !smith && !factorySeed && !!project;
  const currentBranch = branchQuery.data?.current ?? null;
  const branch =
    inFactory && factory.deliver
      ? null
      : picksStart && startBranch
        ? startBranchLabel(startBranch, currentBranch)
        : ((picksBase ? worktreeBaseBranch(worktreeBase) : null) ?? currentBranch);
  const filesQuery = useQuery({
    enabled: !!project,
    queryFn: daemonQuery<ProjectFile[]>("file.list", { project }),
    queryKey: ["fileList", "new", project],
  });
  const projectFiles = Array.isArray(filesQuery.data) ? filesQuery.data : [];

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  const { create, setShareContext, setTags, shareContext, tags } = useTaskCreation({
    agent,
    advisor: advisor.pick,
    agentOptions,
    backlogItemId,
    close,
    configPicks,
    factory,
    mode,
    onCreated,
    project,
    chat,
    selectedWorkflow,
    useWorktree,
    workflow,
    worktreeBase,
    checkoutBranch: picksStart && startBranch ? { from: currentBranch, to: startBranch } : null,
  });

  const startAsSmith = useSmithStart({
    backlogItemId,
    close,
    onCreated,
    orchestrator: !useWorktree,
    project,
    smith,
    useWorktree,
  });

  const startBatch = async () => {
    if (!workflow) return;
    const ids = factoryItems.map((item) => item.id);
    const { model } = splitConfigPicks(agentOptions, configPicks);
    const result = await startMany(ids, {
      agent,
      deliver: factory.deliver,
      model: model ?? null,
      runLocation: factory.location,
      workflow,
    });
    if (result) close();
  };

  const runningForProject = snapshot.services.filter(
    (service) =>
      service.project === project && service.status === "running" && service.allocatedPort > 0,
  );
  const canStart =
    Boolean(agent || smith) &&
    (factorySeed
      ? !!selectedWorkflow && factoryItems.length > 0
      : (!!prompt.trim() || dictationPending) &&
        (!!project || chat) &&
        (!inFactory || !!selectedWorkflow));
  const startLabel = factorySeed
    ? `Start ${factoryItems.length} in Factory`
    : inFactory
      ? "Start in Factory"
      : smith
        ? `Start as ${smith.name}`
        : "Start task";
  const workspaceLine = chat ? (
    CHAT_LINE
  ) : inFactory ? (
    <FactoryLocationNote options={factory} />
  ) : useWorktree ? (
    worktreeLine(worktreeBase)
  ) : (
    "Runs in your current checkout."
  );

  const branchPicker = picksStart ? (
    <StartBranchPicker
      branches={branchQuery.data}
      project={project}
      value={startBranch}
      onChange={setStartBranch}
    />
  ) : picksBase && !factorySeed ? (
    <BasePicker
      branches={branchQuery.data}
      project={project}
      value={worktreeBase}
      onChange={setWorktreeBase}
    />
  ) : null;

  const toolbar = (
    <>
      <HarnessChip
        agents={agentChoices}
        agent={agent}
        title={
          currentAgent ? "Runs " + currentAgent.acpCommand + " for this task" : "Choose a harness"
        }
        onChange={changeAgent}
        smiths={mode !== "factory" && !factorySeed ? projectSmiths : undefined}
        smith={smith}
        onSmith={changeSmith}
      />
      <ChipDivider />
      {smith ? (
        <SmithLockedChips
          smith={smith}
          accountLabel={snapshot.accounts?.find((a) => a.id === smith.accountId)?.label}
        />
      ) : (
        <AgentConfigBar
          options={agentOptions.map((opt) =>
            configRole(opt) === "model" && currentAgent?.lastModel
              ? ({ ...opt, inheritedValue: currentAgent.lastModel } as typeof opt & {
                  inheritedValue: string;
                })
              : opt,
          )}
          picks={configPicks}
          loading={probeLoading}
          onSelect={(option, value) =>
            setConfigPicks((previous) => ({ ...previous, [option.id]: value }))
          }
        />
      )}
      {!factorySeed && !smith && (
        <>
          <ChipDivider />
          <AdvisorPicker agents={agentChoices} available={!inFactory && !!agent} state={advisor} />
        </>
      )}
      <ChipDivider />
      {!inFactory && !chat && (
        <ToggleChip
          active={useWorktree}
          icon={GitBranch}
          label="Worktree"
          title="Run in an isolated git worktree, where the agent works without delegating. Remembered for the next task."
          onClick={() => setUseWorktree(!useWorktree)}
        />
      )}
      {!factorySeed && !smith && !chat && (
        <ToggleChip
          active={shareContext}
          icon={Share2}
          label="Services"
          title={
            runningForProject.length > 0
              ? "Agent sees " +
                runningForProject
                  .map((service) => service.name + ":" + service.allocatedPort)
                  .join(", ")
              : "No services running for this project."
          }
          onClick={() => setShareContext((current) => !current)}
        />
      )}
    </>
  );

  if (!open) return null;

  return (
    <div
      data-testid="new-task-page"
      className="glass-opaque flex h-full min-h-0 flex-col bg-background"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[1100px] flex-col justify-center gap-6 px-4 pb-14 sm:px-6">
          {/* Nothing between the title and the composer may appear or disappear
              with the mode: this block anchors the screen, and the pipeline
              picker lives in the run-context row below instead. */}
          <div className="flex flex-col items-center gap-3">
            <ComposerHeading
              project={project}
              projects={pickable}
              locked={!!factorySeed}
              onChange={changeProject}
              onAddProject={onAddProject}
              chat={chat}
              onNoProject={factorySeed ? undefined : chooseNoProject}
            />
            <ModeSelector
              chat={chat}
              mode={mode}
              hasValidWorkflows={hasValidWorkflows}
              factoryOnly={!!factorySeed}
              onChange={changeMode}
            />
          </div>

          {/* The composer is the only bordered island on this screen: everything
              else — mode, run context, tags — sits flat on the canvas so the eye
              lands on the one thing that has to be filled in. */}
          <div>
            {/* No `key` here on purpose: remounting the composer when the
                project or harness changes threw away the prompt already typed. */}
            {factorySeed ? (
              <FactoryItems items={factoryItems} toolbar={toolbar} />
            ) : (
              <Composer
                ref={composerRef}
                className="p-0"
                initialValue={prompt}
                onDraftChange={setPrompt}
                voice={{ project, branch }}
                onDictationPendingChange={setDictationPending}
                files={projectFiles}
                filesLoading={filesQuery.isLoading}
                imageSupported
                hideSendButton
                onSend={smith ? startAsSmith : create}
                toolbar={toolbar}
                placeholder={
                  selectedWorkflow
                    ? "What should the " + selectedWorkflow.name + " Factory task work on?"
                    : smith
                      ? `What should ${smith.name} work on?`
                      : "What should the agent do?"
                }
              />
            )}

            <div className="mt-2 flex min-h-8 items-center gap-2">
              {inFactory && (
                <WorkflowPicker
                  workflows={workflows}
                  selected={selectedWorkflow}
                  onSelect={changeWorkflow}
                  onEject={ejectWorkflow}
                />
              )}
              <div
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-1.5 text-[11px]",
                  inFactory && !selectedWorkflow ? "text-warn" : "text-muted-foreground",
                )}
              >
                {inFactory && !selectedWorkflow ? (
                  <span className="truncate">Select a valid workflow before starting.</span>
                ) : (
                  <>
                    {branchPicker ? (
                      <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1">
                        {branchPicker}
                      </div>
                    ) : (
                      branch && (
                        <>
                          <GitBranch aria-hidden className="size-3 shrink-0" />
                          <span className="max-w-48 truncate font-medium text-foreground/75">
                            {branch}
                          </span>
                        </>
                      )
                    )}
                    <span className="truncate">
                      {(branchPicker || branch) && (
                        <span aria-hidden className="mr-1.5">
                          ·
                        </span>
                      )}
                      {agent || smith
                        ? workspaceLine
                        : "Show an agent in Settings to start a task."}
                    </span>
                  </>
                )}
              </div>
              {!smith && (
                <>
                  <label htmlFor="task-tags" className="sr-only">
                    Tags
                  </label>
                  <input
                    id="task-tags"
                    value={tags}
                    onChange={(event) => setTags(event.target.value)}
                    placeholder="Tags"
                    className="h-8 w-28 shrink-0 rounded-md bg-transparent px-2 text-[13px] transition-colors placeholder:text-muted-foreground/70 hover:bg-secondary/60 focus-visible:bg-secondary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  />
                </>
              )}
              <Button
                type="button"
                size="sm"
                onClick={() => (factorySeed ? void startBatch() : composerRef.current?.submit())}
                disabled={!canStart}
                className="h-8 shrink-0"
              >
                {startLabel}
              </Button>
            </div>
            {inFactory && <FactoryOptions options={factory} />}
          </div>

          {/* Reserved so that switching modes — or landing in Workflow with no
              pipeline picked yet, where the preview has nothing to draw — never
              re-centres the column above it. */}
          <div className="min-h-[4.5rem]">
            <RunPreview
              agent={smith?.agent ?? agent}
              agents={agentChoices}
              mode={mode}
              workflow={selectedWorkflow}
              deliver={inFactory && factory.deliver}
              smith={smith}
              canDelegate={!chat && !isolated && (!!smith || !advisor.pick)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
