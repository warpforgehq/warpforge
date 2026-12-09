// Redaction, configuration and the pure projections.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseConfig } from '../src/config.ts';
import type { SessionUpdate, WorkflowMeta } from '../src/daemon/types.ts';
import { checkWorkflow, pinsModel } from '../src/tools/create.ts';
import { sensitiveFile, show } from '../src/view/redact.ts';
import { pendingPermissions, turnId } from '../src/view/session.ts';
import { rawConfig } from './support/fixtures.ts';

const worktree = '/Users/o/p/.warpforge/worktrees/t_1';
const text = (input: string) => show(input, { worktree, limit: 500 });

describe('redaction', () => {
  it('hides lines that hold secrets', () => {
    for (const line of [
      'OPENAI_API_KEY=abc', 'export GH_TOKEN=abc', 'Authorization: Bearer abc.def', 'db password is TEST_ONLY_NOT_A_CREDENTIAL',
      'clone https://me:pw@example.com/r.git', 'key sk-proj-abcdefghijklmnopqrstuvwx',
      'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJvd25lciJ9.c2lnbmF0dXJl',
      '{"url":"ws://127.0.0.1:1","token":"0123abcd"}', '  "api_key": "abcd1234",', 'auth: 0123abcd',
    ]) {
      assert.deepEqual(text(line), { text: '[REDACTED]', redacted: true, truncated: false }, line);
    }
    assert.equal(text('a\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----\nb').text,
      'a\n[REDACTED]\n[REDACTED]\n[REDACTED]\nb');
  });

  it('keeps a workflow question readable but still hides credential values', () => {
    const question = (input: string) => show(input, { limit: 500, keywords: false }).text;
    assert.equal(question('Should the token expire after an hour?'), 'Should the token expire after an hour?');
    assert.equal(question('Use sk-proj-abcdefghijklmnopqrstuvwx?'), '[REDACTED]');
  });

  it('stays fast on a line built to slow a pattern down', () => {
    const started = Date.now();
    for (const line of ['://' + ':'.repeat(200_000), 'x'.repeat(2_000_000), '://a:'.repeat(100_000)]) show(line, { limit: 500 });
    assert.ok(Date.now() - started < 2_000);
  });

  it('makes worktree paths relative and hides other host paths', () => {
    assert.deepEqual(text(`edited ${worktree}/src/a.rs`), { text: 'edited <worktree>/src/a.rs', redacted: false, truncated: false });
    for (const suffix of ['private-test/file', 'src/private/notes.txt', 'secrets/provider.json', 'credentials/token.txt']) {
      const shown = text(`See ${worktree}/${suffix}`);
      assert.equal(shown.text, /secrets|credentials/.test(suffix) ? '[REDACTED]' : 'See <host-path>', suffix);
      assert.equal(shown.redacted, true, suffix);
    }
    assert.equal(text(`See "${worktree}/private-test/private notes.txt"`).text, 'See <host-path>');
    assert.equal(text('read "/Users/o/My Files/notes.txt" and /etc/hosts, then docs/tmp/x').text,
      'read "<host-path>" and <host-path>, then docs/tmp/x');
    assert.equal(text('see https://example.com/var/x').text, 'see https://example.com/var/x');
  });

  it('hides every unquoted private worktree path on one line', () => {
    assert.deepEqual(text(`Read ${worktree}/src/private/first.txt and ${worktree}/logs/private/second.txt`), {
      text: 'Read <host-path> and <host-path>', redacted: true, truncated: false,
    });
  });

  it('hides quoted and unquoted private paths while preserving ordinary paths', () => {
    const shown = text(`See "${worktree}/src/private/first notes.txt", ${worktree}/src/ordinary.txt, ${worktree}/src/private/second.txt and '${worktree}/notes/private'`);
    assert.equal(shown.text, 'See <host-path>, <worktree>/src/ordinary.txt, <host-path> and <host-path>');
    assert.equal(shown.redacted, true);
  });

  it('cuts at the requested end and knows secret files', () => {
    assert.equal(show('abcdef', { limit: 3 }).text, 'abc');
    assert.equal(show('abcdef', { limit: 3, keep: 'end' }).text, 'def');
    assert.ok(sensitiveFile('app/.env.local') && sensitiveFile('certs/server.pem'));
    assert.ok(!sensitiveFile('src/environment.rs'));
  });
});

describe('permissions and turns', () => {
  const request: SessionUpdate = { kind: 'permission_request', request_id: 'r', title: 'Run', options: ['allow', 'deny'], tool_call_id: 'c' };

  it('offers deny only, and forgets answered or abandoned requests', () => {
    const [pending] = pendingPermissions([request]);
    assert.deepEqual(pending!.choices, ['deny']);
    assert.equal(pending!.details_complete, false);
    assert.deepEqual(pendingPermissions([request, { kind: 'permission_resolved', request_id: 'r', outcome: 'deny' }]), []);
    assert.deepEqual(pendingPermissions([request, { kind: 'turn_ended', stop_reason: 'cancelled' }]), []);
    assert.equal(turnId('s', []), 's:0');
    assert.equal(turnId('s', [{ kind: 'turn_ended', stop_reason: 'end_turn' }]), 's:1');
  });
});

describe('workflow selection', () => {
  const meta = (stages: string[], stageAgents: (string | null)[]): WorkflowMeta => ({ id: 'w', valid: true, stages, stageAgents });

  it('requires the exact implementer and reviewer pair', () => {
    checkWorkflow(meta(['plan', 'implement', 'review', 'fix'], [null, null, 'claude', null]), 'codex', 'claude');
    assert.throws(() => checkWorkflow(meta(['implement', 'review', 'fix'], ['claude', null, null]), 'codex', 'claude'), /not codex/);
    assert.throws(() => checkWorkflow(meta(['implement', 'review', 'fix'], [null, null, null]), 'codex', 'claude'), /reviews with codex/);
    assert.throws(() => checkWorkflow(meta(['implement', 'verify', 'review', 'fix'], []), 'codex', 'codex'), /verify/);
    // Only the first of several reviewers is visible, so the pair cannot be checked.
    assert.throws(() => checkWorkflow(meta(['implement', 'review×2', 'fix'], []), 'codex', 'codex'), /exactly one reviewer/);
  });
});

describe('workflow model pins', () => {
  it('sees a model pinned on the implement or fix stage only', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wmb-pins-'));
    await mkdir(join(root, '.warpforge', 'workflows'), { recursive: true });
    const pinned = async (yaml: string) => {
      await writeFile(join(root, '.warpforge', 'workflows', 'w.yaml'), yaml);
      return pinsModel(root, 'w');
    };
    assert.equal(await pinned('implement:\n  agent: codex\n  model: m-1\n'), true);
    assert.equal(await pinned('fix: { agent: codex, model: "m-1" }\n'), true);
    assert.equal(await pinned('"implement":\n  agent: codex\n  model:\n    m-1\n'), true);
    assert.equal(await pinned('{ implement: { agent: codex, model: m-1 } }\n'), true);
    assert.equal(await pinned('shared: &lead\n  model: m-1\nimplement: *lead\n'), true);
    assert.equal(await pinned('implement:\n  prompt: |\n    Pick the data\n    model: carefully\n  agent: codex\n'), false);
    assert.equal(await pinned('implement: {\n  prompt: "do it", model: m-2\n}\n'), true);
    assert.equal(await pinned('implement:\n  ? model\n  : m-2\n'), true);
    assert.equal(await pinned('implement:\n  prompt: "Pick the model: carefully"\n  agent: codex\n'), false);
    assert.equal(await pinned('implement:\n  agent: codex\n  # model: m-1\nreview:\n  reviewers:\n    - agent: claude\n      model: m-2\n'), false);
    assert.equal(await pinsModel(root, 'review-loop'), false);
    await rm(root, { recursive: true, force: true });
  });
});

describe('configuration', () => {
  it('accepts valid settings and rejects unsafe values', () => {
    const base = rawConfig('/tmp/x', { audience: 'https://api.test/a', origin: null, read_scope: 'warpforge:read', run_scope: 'warpforge:write' });
    assert.equal(parseConfig(base).audience, 'https://api.test/a');
    for (const bad of [
      { resource: 'http://bridge.test/mcp' }, { resource: 'https://bridge.test/other' }, { jwks: 'https://elsewhere.test/jwks' },
      { issuer: 'https://u:p@issuer.test/' }, { run_scope: 'warpforge:read' }, { project_path: 'relative' }, { base: '-x' },
      { repository: 'nope' }, { workflows: [] }, { typo: 1 }, { owner_subject: '' },
    ]) {
      assert.throws(() => parseConfig({ ...base, ...bad }), JSON.stringify(bad));
    }
  });

  it('rejects obsolete Draft PR delivery configuration', () => {
    const base = rawConfig('/tmp/x');
    assert.throws(() => parseConfig({ ...base, allow_draft_delivery: true }), /unknown fields: allow_draft_delivery/);
  });
});
