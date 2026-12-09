// A throwaway, unmodified Warpforge daemon: its own HOME, a disposable git
// repository, scripted ACP agents from Warpforge's own test fixtures and a fake
// `gh`. On macOS it also runs under sandbox-exec, with no external network, no
// Keychain and no access to the real home's agent or Warpforge directories.
//
// Needs WARPFORGE_BIN (the official binary) and WARPFORGE_FIXTURES (its
// repository's tests/fixtures directory).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig, type Config } from '../../src/config.ts';
import { DaemonClient } from '../../src/daemon/client.ts';
import { State } from '../../src/state.ts';
import { createExclusive, type Context } from '../../src/tools/context.ts';

export const BIN = process.env.WARPFORGE_BIN;
export const FIXTURES = process.env.WARPFORGE_FIXTURES;
if (!BIN || !FIXTURES) throw new Error('test:official requires WARPFORGE_BIN and WARPFORGE_FIXTURES from an unmodified official Warpforge release');
export const skip = false;

export const REPOSITORY = 'test-owner/disposable';

export interface Harness {
  home: string;
  project: string;
  context: Context;
  config: Config;
  /** Unrestricted RPC for setting the scene; the bridge itself cannot do this. */
  admin: (method: string, params?: Record<string, unknown>) => Promise<any>;
  restart: () => Promise<void>;
  stop: () => Promise<void>;
}

export interface Options {
  /** Mock script per agent id: `{ codex: ['impl'], claude: ['approve'] }`. */
  agents?: Record<string, string[]>;
  /** Raw ACP command per agent id, overriding `agents`. */
  commands?: Record<string, string>;
}

const sh = (cwd: string, ...argv: string[]) => execFileSync('git', argv, { cwd, stdio: 'pipe' });

const workflow = (name: string, implementer: string, reviewer: string, rounds: number) => `version: 1
name: ${name}
implement:
  agent: ${implementer}
  prompt: "Implement: {{task_prompt}}"
review:
  max_rounds: ${rounds}
  on_limit: ask
  reviewers:
    - agent: ${reviewer}
      prompt: "Review: {{task_prompt}}"
`;

async function until<T>(what: string, check: () => T | undefined | Promise<T | undefined>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
export { until };

export async function startHarness(options: Options = {}): Promise<Harness> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wmb-')));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const bare = join(root, 'origin.git');
  const project = join(root, 'disposable');
  for (const dir of [home, bin]) mkdirSync(dir);

  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'pipe' });
  execFileSync('git', ['init', '-b', 'main', project], { stdio: 'pipe' });
  mkdirSync(join(project, '.warpforge', 'workflows'), { recursive: true });
  writeFileSync(join(project, '.warpforge', 'workflows', 'test-review-workflow.yaml'), workflow('Codex then Claude', 'codex', 'claude', 3));
  writeFileSync(join(project, '.warpforge', 'workflows', 'one-round.yaml'), workflow('One round', 'codex', 'claude', 1));
  writeFileSync(join(project, 'README.md'), 'disposable\n');
  sh(project, 'config', 'user.name', 'Test');
  sh(project, 'config', 'user.email', 'test@example.invalid');
  sh(project, 'config', 'commit.gpgsign', 'false');
  sh(project, 'add', '-A');
  sh(project, 'commit', '-m', 'init');
  sh(project, 'push', bare, 'main');
  const url = `https://github.com/${REPOSITORY}.git`;
  sh(project, 'remote', 'add', 'origin', url);
  sh(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  sh(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  // Only the daemon sees this rewrite, so its fetches and pushes stay local.
  writeFileSync(join(home, '.gitconfig'), `[url "${bare}"]\n\tinsteadOf = ${url}\n[user]\n\tname = Test\n\temail = test@example.invalid\n`);

  symlinkSync(process.execPath, join(bin, 'node'));

  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHELL: '/usr/bin/false', TMPDIR: tmpdir(), LANG: 'en_US.UTF-8', GIT_CONFIG_NOSYSTEM: '1' };
  const real = homedir();
  const sandbox = existsSync('/usr/bin/sandbox-exec')
    ? ['/usr/bin/sandbox-exec', '-p', [
        '(version 1)(allow default)',
        '(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))',
        `(deny file-write* (subpath "${real}"))`,
        ...['.warpforge', '.claude', '.codex', '.config/gh', 'Library/Keychains'].map((d) => `(deny file-read* (subpath "${real}/${d}"))`),
        '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd"))',
      ].join('')]
    : [];
  const endpointFile = join(home, '.warpforge', 'daemon.json');

  let child: ChildProcess;
  let output = '';
  const launch = async () => {
    rmSync(endpointFile, { force: true });
    const argv = [...sandbox, BIN!, 'daemon', '--owner', 'external'];
    child = spawn(argv[0]!, argv.slice(1), { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.on('data', (d) => { output += d; });
    child.stderr!.on('data', (d) => { output += d; });
    await until('daemon endpoint', () => {
      if (child.exitCode !== null) throw new Error(`daemon exited: ${output.slice(-2_000)}`);
      return existsSync(endpointFile) || undefined;
    });
  };
  const halt = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
    await exited;
    clearTimeout(timer);
  };
  await launch();

  const admin = async (method: string, params: Record<string, unknown> = {}) => {
    const { url: address, token } = JSON.parse(readFileSync(endpointFile, 'utf8'));
    const socket = new WebSocket(address);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    socket.send(JSON.stringify({ auth: token }));
    try {
      return await new Promise((resolve, reject) => {
        socket.onmessage = (message) => {
          const frame = JSON.parse(String(message.data));
          if (frame.id !== 1) return;
          if (frame.error) reject(new Error(`${method}: ${frame.error.message}`));
          else resolve(frame.result);
        };
        socket.send(JSON.stringify({ id: 1, method, params }));
      });
    } finally {
      socket.close();
    }
  };

  const agents = options.agents ?? { codex: ['impl'], claude: ['approve'] };
  const commands = options.commands ?? Object.fromEntries(Object.entries(agents).map(([id, script]) => [
    id, `node '${join(FIXTURES!, 'mock-acp-workflow.mjs')}' '${join(root, `${id}.turn`)}' ${script.join(' ')}`,
  ]));
  await admin('project.add', { path: project, name: 'disposable' });
  await admin('agents.update', {
    agents: Object.entries(commands).map(([id, acpCommand]) => ({ id, displayName: id, acpCommand, enabled: true, models: [] })),
  });
  // The default free-disk floor could hold every task on a full laptop.
  await admin('runner.updateSettings', { project: 'disposable', patch: { minFreeGb: 0, maxPerDay: 50, maxConcurrent: 2 } });

  const config = parseConfig({
    port: 0,
    resource: 'https://bridge.test/mcp',
    issuer: 'https://issuer.test/',
    jwks: 'https://issuer.test/jwks',
    owner_subject: 'test-owner-subject',
    oauth_client_id: 'test-client',
    repository: REPOSITORY,
    project: 'disposable',
    project_path: project,
    base: 'main',
    workflows: ['test-review-workflow', 'one-round'],
    state_file: join(root, 'bridge', 'state.json'),
    daemon_file: endpointFile,
  });
  const context: Context = {
    config,
    daemon: new DaemonClient({ endpointFile, clientVersion: 'test', project: config.project, projectPath: config.project_path }),
    state: await State.load(config.state_file),
    exclusive: createExclusive(),
    sent: new Set(),
  };

  return {
    home,
    project,
    config,
    context,
    admin,
    restart: async () => { await halt(); await launch(); },
    stop: async () => {
      context.daemon.close();
      await context.state.close();
      await halt();
      if (process.env.WMB_KEEP) console.error(`kept ${root}`);
      else rmSync(root, { recursive: true, force: true });
    },
  };
}
