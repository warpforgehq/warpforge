// What agent-authored text looks like once it leaves the machine: secrets and
// host paths removed, length bounded. Pattern matching errs towards hiding a
// line; it is not a guarantee.

const HIDDEN_PATH = '<host-path>';

const MARKERS = [
  'password', 'passwd', 'secret', 'api_key', 'apikey', 'api-key', '_token', 'token=', 'token:',
  'private_key', 'privatekey', 'authorization:', 'bearer ', 'cookie:', 'credential',
];

/** Whole words that hide a line, as Warpforge's own `redact_secrets` does. */
const WORDS = new Set(['auth', 'token', 'bearer', 'authorization', 'auth_token', 'access_token', 'api_token', 'api_key', 'apikey']);

/** Prefixes of well-known credential formats, with the shortest real length. */
const TOKEN_PREFIXES: [string, number][] = [
  ['sk-', 20], ['sk_live_', 20], ['ghp_', 20], ['gho_', 20], ['ghu_', 20], ['ghs_', 20], ['ghr_', 20],
  ['github_pat_', 20], ['glpat-', 20], ['xoxb-', 20], ['xoxp-', 20], ['AKIA', 20], ['AIza', 30], ['eyJ', 40],
];

const HOST_ROOTS = [
  '/Users/', '/home/', '/private/', '/var/', '/tmp/', '/etc/', '/Volumes/', '/opt/', '/Library/',
  '/Applications/', '/root/', '~/',
];

/** Characters of one text that are examined; the rest is dropped. */
const MAX_INPUT = 200_000;

export interface Shown { text: string; redacted: boolean; truncated: boolean }

function holdsSecret(line: string, keywords: boolean): boolean {
  const lower = line.toLowerCase();
  if (keywords && (MARKERS.some((marker) => lower.includes(marker)) || lower.split(/[^a-z0-9_]+/).some((word) => WORDS.has(word)))) return true;
  // scheme://user:password@host
  if (/:\/\/[^/\s"':]*:[^/\s"']*@/.test(line)) return true;
  return line.split(/[^A-Za-z0-9_.-]+/).some((word) =>
    TOKEN_PREFIXES.some(([prefix, length]) => word.startsWith(prefix) && word.length >= length));
}

function hideHostPaths(line: string): { line: string; hidden: boolean } {
  let out = '';
  let hidden = false;
  let previous = '';
  let at = 0;
  while (at < line.length) {
    const boundary = previous === '' || !/[\p{L}\p{N}_.-]/u.test(previous);
    if (boundary && HOST_ROOTS.some((root) => line.startsWith(root, at))) {
      // A quoted path ends at its quote, so one with spaces is hidden whole.
      const quoted = previous === '"' || previous === "'" || previous === '`';
      const stop = quoted ? new RegExp(`[${previous}\\\\]`) : /[\s"'`)\]}>,;|]/;
      const found = line.slice(at).search(stop);
      at = found < 0 ? line.length : at + found;
      out += HIDDEN_PATH;
      previous = '>';
      hidden = true;
      continue;
    }
    previous = line[at]!;
    out += previous;
    at += 1;
  }
  return { line: out, hidden };
}

/**
 * @param options.keep which end of an over-long text to keep
 * @param options.keywords false for a question the owner must be able to read:
 * only credential-shaped values are hidden then, not lines that name one
 */
export function show(
  text: string,
  options: { worktree?: string | undefined; limit: number; keep?: 'start' | 'end'; keywords?: boolean },
): Shown {
  const { worktree, limit, keep = 'start', keywords = true } = options;
  // Agent text has no size limit, and pattern matching must not take long on it.
  const oversized = text.length > MAX_INPUT;
  if (oversized) text = keep === 'start' ? text.slice(0, MAX_INPUT) : text.slice(-MAX_INPUT);
  let redacted = false;
  let inKey = false;
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const beginsKey = raw.includes('-----BEGIN') && raw.includes('PRIVATE KEY');
    if (inKey || beginsKey || holdsSecret(raw, keywords)) {
      inKey = (inKey || beginsKey) && !raw.includes('-----END');
      redacted = true;
      lines.push('[REDACTED]');
      continue;
    }
    const relative = worktree ? raw.replaceAll(worktree, '<worktree>') : raw;
    // Hide the entire worktree-relative path when it names private material;
    // replacing only the absolute prefix would still disclose its suffix.
    const privateComponent = /(?:^|\/)(?:private-test|private|secrets?|credentials?)(?:\/|$)/i;
    const worktreePath = /(["'`])(<worktree>\/[^"'`\r\n]*)\1|<worktree>\/[^\s"'`)\]},;|<>]+/g;
    const sanitized = relative.replace(worktreePath, (path, _quote, quotedPath?: string) =>
      privateComponent.test(quotedPath ?? path) ? HIDDEN_PATH : path);
    const { line, hidden } = hideHostPaths(sanitized);
    redacted ||= hidden || sanitized !== relative;
    lines.push(line);
  }
  const chars = Array.from(lines.join('\n'));
  const truncated = oversized || chars.length > limit;
  const kept = !truncated ? chars : keep === 'start' ? chars.slice(0, limit) : chars.slice(chars.length - limit);
  return { text: kept.join(''), redacted, truncated };
}

export const clean = (text: string, limit: number, worktree?: string) => show(text, { worktree, limit }).text;

/** Redact every string inside a value passed through from the daemon. */
export function scrub(value: unknown, worktree?: string, limit = 2_000): unknown {
  if (typeof value === 'string') return clean(value, limit, worktree);
  if (Array.isArray(value)) return value.map((item) => scrub(item, worktree, limit));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item, worktree, limit)]));
  }
  return value;
}

/** File names whose contents are never returned. */
export function sensitiveFile(path: string): boolean {
  const name = (path.split('/').pop() ?? path).toLowerCase();
  return name.startsWith('.env') || name.startsWith('id_rsa') || name.startsWith('id_ed25519')
    || name === '.npmrc' || name === '.netrc'
    || ['.pem', '.key', '.p12', '.pfx', '.keystore'].some((suffix) => name.endsWith(suffix))
    || ['credential', 'secret'].some((word) => name.includes(word));
}
