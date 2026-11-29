/** Key names that hold, or point at, credentials. Matched case-insensitively. */
const SECRET_KEY =
  /(token|secret|password|passwd|credential|api[-_]?key|account[-_]?id|^accounts$|authorization|cookie|vault|private[-_]?key)/i;

/**
 * Whether a field name looks like it carries a credential.
 * @param key the field name
 * @returns true when the field must never be exported
 */
export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

/** Maps keyed by user-chosen names (projects, agents, panels), whose keys are data, not fields. */
const NAME_KEYED = new Set([
  "projectWords",
  "panelSizes",
  "hiddenModels",
  "customModels",
  "prAssistantModelByAgent",
  "configOverrides",
]);

/**
 * Drop every credential-looking field, at any depth. The exporters already
 * copy fields from an allowlist; this is the second line behind them.
 * @param value any JSON value
 * @param namesAreData whether this object's keys are user-chosen names
 * @returns a copy without secret-named fields
 */
export function stripSecrets<T>(value: T, namesAreData = false): T {
  if (Array.isArray(value)) return value.map((entry) => stripSecrets(entry)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => namesAreData || !isSecretKey(key))
      .map(([key, entry]) => [key, stripSecrets(entry, NAME_KEYED.has(key))]),
  ) as T;
}

const ENV_ASSIGNMENT = /^\s*(?:env\s+)?(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S*)\s+)+/;

/**
 * Remove leading `NAME=value` assignments from an agent command, where an API
 * key is usually put.
 * @param command the agent's launch command
 * @returns the command without its inline environment
 */
export function stripInlineEnv(command: string): string {
  return command.replace(ENV_ASSIGNMENT, "").trim();
}
