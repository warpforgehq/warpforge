// The parts of Warpforge's wire protocol (v0.35.3, protocol 1) the bridge reads.
// A method's own parameters are snake_case, but the structs nested in them
// (`factory`) are camelCase, and an unknown field is silently ignored. Records
// are camelCase, except the fields inside session updates.

export interface ProjectInfo { name: string; path: string }

export interface QueuedPrompt { id: string; text: string; initiator: string }

export interface WorkflowWaiting {
  kind: 'question' | 'limit' | 'paused';
  stage?: string;
  question?: string;
  barrierId?: string;
  pauseReason?: string;
}

export interface WorkflowRunInfo {
  workflowId: string;
  stage: 'plan' | 'implement' | 'review' | 'fix' | 'verify' | 'done' | 'failed';
  round: number;
  maxRounds: number;
  verdict?: 'approve' | 'request_changes';
  waiting?: WorkflowWaiting;
  pauseRequested?: boolean;
  report?: string;
}

export interface TaskInfo {
  id: string;
  project: string;
  prompt: string;
  agent: string;
  status: 'queued' | 'running' | 'waiting' | 'blocked' | 'interrupted' | 'done';
  tags: string[];
  title?: string;
  createdAt: number;
  updatedAt: number;
  filesChanged: number;
  blockedReason?: string | null;
  worktree?: string;
  baseBranch?: string;
  parentTaskId?: string;
  workflowRun?: WorkflowRunInfo;
  backlogItemId?: string;
  model?: string;
  pendingPermission?: boolean;
  queuedPrompts?: QueuedPrompt[];
}

export interface AgentConfig {
  id: string;
  displayName: string;
  enabled: boolean;
  models?: unknown[];
}

export interface Snapshot {
  projects: ProjectInfo[];
  tasks: TaskInfo[];
  agents: AgentConfig[];
}

export type SessionUpdate =
  | { kind: 'user_message'; text: string }
  | { kind: 'agent_text'; text: string }
  | { kind: 'tool_call'; tool_call_id: string; title: string; status: string; tool_kind?: string; content?: string }
  | { kind: 'file_edit'; path: string }
  | { kind: 'permission_request'; request_id: string; title: string; options: string[]; tool_call_id?: string; browser_origin?: string }
  | { kind: 'permission_resolved'; request_id: string; outcome: string }
  | { kind: 'turn_ended'; stop_reason: string }
  | { kind: 'plan'; entries: { content: string; status: string }[] }
  | { kind: 'workflow_event'; event: string; title: string; detail?: string; stage?: string };

export interface RunnerEntry {
  taskId: string;
  itemId?: string | null;
  state: 'queued' | 'running' | 'delivering' | 'delivered';
  deliver: boolean;
  prUrl?: string | null;
  prNumber?: number | null;
  wait?: unknown;
}

export interface RunnerStatus {
  settings: Record<string, unknown>;
  entries: RunnerEntry[];
  dispatchedToday: number;
  hold?: unknown;
  checkout?: unknown;
}

export interface ItemRun {
  id: string;
  taskId?: string | null;
  outcome: string;
  detail?: string | null;
  prUrl?: string | null;
  prNumber?: number | null;
  deliver: boolean;
  rounds: number;
  fixRounds: number;
  dispatchedAt: number;
}

export interface WorkflowMeta {
  id: string;
  valid: boolean;
  error?: string;
  stages?: string[];
  stageAgents?: (string | null)[];
}

export interface BacklogItem {
  id: string;
  number: number;
  project: string;
  title: string;
  body: string;
  status: string;
  priority: string;
  taskId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface BacklogPage {
  items: BacklogItem[];
  page: number;
  pageSize: number;
  total: number;
  hasNextPage: boolean;
}

export interface AgentAccountLimits {
  agentId: string;
  active: boolean;
  plan?: string | null;
  windows: unknown[];
  exhausted: boolean;
  fetchedAt: number;
  source: string;
  error?: string | null;
}
