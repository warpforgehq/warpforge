import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { afterEach, describe, it } from 'node:test';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('state ownership', () => {
  it('writes schema 2 and rejects mutations after close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wmb-state-'));
    dirs.push(dir);
    const path = join(dir, 'state.json');
    const { State } = await import('../src/state.ts');
    const state = await State.load(path);
    await state.put('key', { fingerprint: 'f', repository: 'owner/repo', project: 'p' });
    await state.close();
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).version, 2);
    await assert.rejects(state.put('late', { fingerprint: 'f', repository: 'owner/repo', project: 'p' }), /state is closed/);
    await assert.rejects(state.remove('key'), /state is closed/);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, 'utf8')).operations), ['key']);
  });

  it('preserves and explicitly rejects an incompatible legacy journal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wmb-state-'));
    dirs.push(dir);
    const path = join(dir, 'state.json');
    const legacy = JSON.stringify({ version: 1, operations: {
      created: { fingerprint: 'f', repository: 'owner/repo', project: 'p', task_id: 't_legacy', deliver: true },
      pending: { fingerprint: 'g', repository: 'owner/repo', project: 'p', deliver: false },
    } });
    writeFileSync(path, legacy, { mode: 0o640 });
    chmodSync(path, 0o640);
    const { State } = await import('../src/state.ts');
    await assert.rejects(State.load(path), /version 1\. Preserve this file and configure a separate state_file/);
    assert.equal(readFileSync(path, 'utf8'), legacy);
    assert.equal(statSync(path).mode & 0o777, 0o640);
  });

  it('rejects concurrent process startup and recovers after an owner crashes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wmb-state-'));
    dirs.push(dir);
    const path = join(dir, 'state.json');
    const moduleUrl = pathToFileURL(join(process.cwd(), 'src/state.ts')).href;
    const owner = spawn(process.execPath, ['--input-type=module', '-e',
      `import { State } from ${JSON.stringify(moduleUrl)}; await State.load(process.argv[1]); console.log('owned'); setInterval(() => {}, 1000);`, path],
    { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    owner.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    const deadline = Date.now() + 5_000;
    while (!output.includes('owned') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(output, /owned/);

    const contender = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { State } from ${JSON.stringify(moduleUrl)}; try { await State.load(process.argv[1]); console.log('unexpected'); process.exitCode = 2; } catch (error) { console.log(error.message); }`, path],
    { encoding: 'utf8' });
    assert.equal(contender.status, 0, contender.stderr);
    assert.match(contender.stdout, /already owned by another process/);

    owner.kill('SIGKILL');
    await once(owner, 'exit');
    // proper-lockfile treats a lock as stale only after its full stale window.
    await new Promise((resolve) => setTimeout(resolve, 6_200));
    const recovered = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { State } from ${JSON.stringify(moduleUrl)}; const state = await State.load(process.argv[1]); console.log('recovered'); await state.close();`, path],
    { encoding: 'utf8' });
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.match(recovered.stdout, /recovered/);
  });
});
