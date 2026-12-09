// OAuth settings protect the bridge endpoint; project settings scope daemon access.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export interface Config {
  port: number;
  resource: string;
  issuer: string;
  jwks: string;
  owner_subject: string;
  oauth_client_id: string;
  audience: string;
  read_scope: string;
  run_scope: string;
  origin?: string;
  repository: string;
  project: string;
  project_path: string;
  base: string;
  workflows: string[];
  /** Where operation keys are remembered. */
  state_file: string;
  /** Warpforge's endpoint file with its address and token. */
  daemon_file: string;
}

const KEYS = new Set([
  'port', 'resource', 'issuer', 'jwks', 'owner_subject', 'oauth_client_id', 'audience', 'read_scope',
  'run_scope', 'origin', 'repository', 'project', 'project_path', 'base', 'workflows', 'state_file', 'daemon_file',
]);

export const atom = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value);

function httpsUrl(value: unknown, name: string): URL {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(`config: ${name} must be an HTTPS URL without credentials, query or fragment`);
  }
  return url;
}

export function parseConfig(input: unknown): Config {
  if (!input || typeof input !== 'object') throw new Error('config: expected a JSON object');
  const raw = input as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((key) => !KEYS.has(key));
  if (unknown.length) throw new Error(`config: unknown fields: ${unknown.join(', ')}`);

  const resource = httpsUrl(raw.resource, 'resource');
  const issuer = httpsUrl(raw.issuer, 'issuer');
  const jwks = httpsUrl(raw.jwks, 'jwks');
  if (resource.pathname !== '/mcp') throw new Error('config: resource path must be /mcp');
  if (jwks.origin !== issuer.origin) throw new Error('config: jwks must be on the issuer origin');

  const scope = (value: unknown, fallback: string) => {
    const result = value ?? fallback;
    if (typeof result !== 'string' || !/^[A-Za-z0-9:._-]+$/.test(result)) throw new Error('config: invalid scope name');
    return result;
  };
  const read_scope = scope(raw.read_scope, 'warpforge:read');
  const run_scope = scope(raw.run_scope, 'warpforge:write');
  if (read_scope === run_scope) throw new Error('config: read_scope and run_scope must differ');

  const path = (value: unknown, fallback: string, name: string) => {
    const result = value ?? fallback;
    if (typeof result !== 'string' || !isAbsolute(result)) throw new Error(`config: ${name} must be an absolute path`);
    return result;
  };
  const repository = raw.repository;
  if (typeof repository !== 'string' || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository)) {
    throw new Error('config: repository must be owner/name');
  }
  const workflows = raw.workflows ?? ['review-loop'];
  if (!Array.isArray(workflows) || !workflows.length || workflows.length > 16 || !workflows.every(atom)) {
    throw new Error('config: workflows must list 1 to 16 workflow ids');
  }
  const port = raw.port;
  if (!Number.isInteger(port) || (port as number) < 0 || (port as number) > 65535) throw new Error('config: invalid port');
  if (typeof raw.owner_subject !== 'string' || !raw.owner_subject) throw new Error('config: owner_subject is required');
  if (!atom(raw.oauth_client_id)) throw new Error('config: invalid oauth_client_id');
  if (!atom(raw.project) || !atom(raw.base) || raw.base.startsWith('-') || raw.base.includes('..')) {
    throw new Error('config: invalid project or base');
  }
  const audience = raw.audience ?? raw.resource;
  if (typeof audience !== 'string' || !audience || /\s/.test(audience)) throw new Error('config: invalid audience');
  if (raw.origin != null && typeof raw.origin !== 'string') throw new Error('config: invalid origin');

  return {
    port: port as number,
    resource: resource.href,
    // The issuer is compared with the token claim as written.
    issuer: raw.issuer as string,
    jwks: jwks.href,
    owner_subject: raw.owner_subject,
    oauth_client_id: raw.oauth_client_id,
    audience,
    read_scope,
    run_scope,
    ...(raw.origin ? { origin: raw.origin as string } : {}),
    repository,
    project: raw.project,
    project_path: path(raw.project_path, '', 'project_path'),
    base: raw.base,
    workflows: workflows as string[],
    state_file: path(raw.state_file, join(homedir(), '.warpforge-mcp-bridge', 'state.json'), 'state_file'),
    daemon_file: path(raw.daemon_file, join(homedir(), '.warpforge', 'daemon.json'), 'daemon_file'),
  };
}

export const loadConfig = async (path: string) => parseConfig(JSON.parse(await readFile(path, 'utf8')));
