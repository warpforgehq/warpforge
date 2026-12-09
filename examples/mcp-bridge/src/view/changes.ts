// Read-only Git validation in the approved checkout. Remote task worktrees are
// deliberately not inspected; Warpforge does not attest their filesystem path.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const gitProgram = (async () => {
  const found = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, 'git')).find((path) => existsSync(path));
  if (!found) return null;
  let binary = await realpath(found);
  if (binary === '/usr/bin/git') binary = (await run('/usr/bin/xcrun', ['--find', 'git'])).stdout.trim();
  const exec = (await run(binary, ['--exec-path'], { cwd: '/' })).stdout.trim();
  return { binary, exec: await realpath(exec) };
})().catch(() => null);

/** Git cannot execute filters, hooks, or network helpers from this boundary. */
async function git(allowed: string[], cwd: string, argv: string[]): Promise<string> {
  const program = await gitProgram;
  if (!program || !existsSync('/usr/bin/sandbox-exec')) throw new Error('no sandbox for git');
  const home = homedir();
  const profile = [
    '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null"))',
    '(deny process-exec*)(allow process-exec (literal (param "GIT")) (subpath (param "EXEC")))',
    '(deny file-read-data (subpath (param "HOME")))',
    `(allow file-read-data ${allowed.map((_, i) => `(subpath (param "P${i}"))`).join(' ')} (literal (string-append (param "HOME") "/.gitconfig")) (subpath (string-append (param "HOME") "/.config/git")))`,
  ].join('');
  const params = [['GIT', program.binary], ['EXEC', program.exec], ['HOME', home], ...allowed.map((path, i) => [`P${i}`, path])]
    .flatMap(([name, value]) => ['-D', `${name}=${value}`]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const { stdout } = await run('/usr/bin/sandbox-exec', [
    ...params, '-p', profile, program.binary, '--no-optional-locks', '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=/dev/null', '-C', cwd, ...argv,
  ], { env, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

/** A read-only git command in the approved project checkout, inside the sandbox. */
export async function projectGit(projectPath: string, ...argv: string[]): Promise<string> {
  const project = await realpath(projectPath);
  return git([project], project, argv);
}
