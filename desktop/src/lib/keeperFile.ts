import { parseDocument } from "yaml";

import { deleteValue, setValue } from "./projectConfig/ops";

/** The keeper file keys the editor writes, as the file spells them. */
export interface KeeperFields {
  name?: string;
  description?: string;
  when?: string;
  agent?: string;
  model?: string;
  effort?: string;
  paths?: string[];
  min_severity?: string;
  instructions?: string;
  prompt?: string;
}

export type KeeperFieldKey = keyof KeeperFields;

const TEXT_KEYS = [
  "name",
  "description",
  "when",
  "agent",
  "model",
  "effort",
  "min_severity",
  "instructions",
  "prompt",
] as const;

const KEYS: readonly KeeperFieldKey[] = [
  "name",
  "description",
  "when",
  "agent",
  "model",
  "effort",
  "paths",
  "min_severity",
  "instructions",
  "prompt",
];

/**
 * The values a keeper file writes itself, without its preset's.
 * @param text The file's YAML.
 * @returns Each key the file sets; unreadable values are left out.
 */
export function readKeeperFields(text: string): KeeperFields {
  const data: unknown = parseDocument(text).toJS();
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const map = data as Record<string, unknown>;
  const fields: KeeperFields = {};
  for (const key of TEXT_KEYS) {
    const value = map[key];
    if (typeof value === "string" || typeof value === "number") fields[key] = String(value);
  }
  if (Array.isArray(map.paths)) fields.paths = map.paths.map(String);
  return fields;
}

function blank(value: string | string[] | undefined): boolean {
  if (Array.isArray(value)) return value.length === 0;
  return !value?.trim();
}

/**
 * Write changed keys into a keeper file's YAML document, leaving its
 * comments, key order and other keys as they are.
 * @param text The file's YAML; empty for a new keeper.
 * @param changes The keys to write; an empty value removes its key.
 * @returns The edited YAML.
 */
export function editKeeperFile(text: string, changes: KeeperFields): string {
  const doc = parseDocument(text);
  for (const key of KEYS) {
    if (!(key in changes)) continue;
    const value = changes[key];
    if (blank(value)) deleteValue(doc, [key]);
    else setValue(doc, [key], Array.isArray(value) ? value : value!.trim());
  }
  return String(doc);
}

function comparable(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value.join("\n") : (value ?? "").trim();
}

/**
 * The keys whose value differs between two field sets.
 * @param before The values the file had.
 * @param after The values the form holds.
 * @returns Only the changed keys, with their new values.
 */
export function changedFields(before: KeeperFields, after: KeeperFields): KeeperFields {
  const changes: KeeperFields = {};
  for (const key of KEYS) {
    if (comparable(before[key]) !== comparable(after[key])) {
      Object.assign(changes, { [key]: after[key] });
    }
  }
  return changes;
}

/**
 * A keeper id, the file stem, made from its name.
 * @param name The keeper's name.
 * @returns Lowercase letters, digits and dashes; `keeper` when nothing is left.
 */
export function keeperIdFromName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "keeper";
}
