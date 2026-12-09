import type { AgentConfig, KeeperDefinition } from "@/protocol";

import { configRole } from "./configRole";

/** The harness, model and effort a keeper runs on; unset keys fall back to the task's agent. */
export interface KeeperRunsOn {
  agent?: string;
  model?: string;
  effort?: string;
}

/**
 * @param agents The configured agents.
 * @param agentId The harness id.
 * @returns That harness's model and effort selectors, when it has been probed.
 */
export function runsOnOptions(agents: readonly AgentConfig[], agentId: string | undefined) {
  const options = agents.find((agent) => agent.id === agentId)?.models ?? [];
  return {
    effort: options.find((option) => configRole(option) === "effort"),
    model: options.find((option) => configRole(option) === "model"),
  };
}

/**
 * @param definition The keeper's parsed definition.
 * @param agents The configured agents.
 * @returns What the keeper runs on, e.g. `opencode · deepseek-v4.1-flash`, or
 *   `Task's agent` when its file names no harness.
 */
export function runsOnLabel(
  definition: Pick<KeeperDefinition, "agent" | "model">,
  agents: readonly AgentConfig[],
): string {
  return [definition.agent || "Task's agent", runsOnModel(definition, agents)]
    .filter(Boolean)
    .join(" · ");
}

/**
 * @param definition The keeper's parsed definition.
 * @param agents The configured agents.
 * @returns The model's display name without its provider prefix, e.g.
 *   `DeepSeek V4.1 Flash` for `OpenCode Go/DeepSeek V4.1 Flash`; undefined
 *   when the file names no model.
 */
export function runsOnModel(
  definition: Pick<KeeperDefinition, "agent" | "model">,
  agents: readonly AgentConfig[],
): string | undefined {
  if (!definition.model) return undefined;
  const name = runsOnOptions(agents, definition.agent).model?.options.find(
    (choice) => choice.value === definition.model,
  )?.name;
  return (name ?? definition.model).split("/").pop();
}
