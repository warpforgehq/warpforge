#!/usr/bin/env node
// Usage: warpforge-mcp-bridge <config.json> [--check]
import { createVerifier } from './auth.ts';
import { loadConfig } from './config.ts';
import { DaemonClient } from './daemon/client.ts';
import { createBridgeServer } from './server.ts';
import { State } from './state.ts';
import { approved, createExclusive, type Context } from './tools/context.ts';

const log = (line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`);

async function main() {
  const [path, flag, ...extra] = process.argv.slice(2);
  if (!path || (flag && flag !== '--check') || extra.length > 0) {
    throw new Error('usage: warpforge-mcp-bridge <config.json> [--check]');
  }
  const config = await loadConfig(path);
  const daemon = new DaemonClient({ endpointFile: config.daemon_file, clientVersion: '0.1.0', project: config.project, projectPath: config.project_path });
  const state = await State.load(config.state_file);
  const context: Context = { config, daemon, state, exclusive: createExclusive(), sent: new Set() };

  if (flag === '--check') {
    // Read-only: proves the configuration parses and Warpforge speaks our protocol.
    const live = await daemon.state();
    await approved(context);
    process.stdout.write(`config ok; Warpforge ${live.daemonVersion}; approved project registered\n`);
    daemon.close();
    await state.close();
    process.exitCode = 0;
    return;
  }

  const server = createBridgeServer(context, createVerifier(config), log);
  server.on('error', (error: NodeJS.ErrnoException) => {
    log(`listen failed: ${error.code}`);
    process.exit(1);
  });
  server.listen(config.port, '127.0.0.1', () => log(`listening on 127.0.0.1:${config.port}/mcp`));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      const stopped = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      void (async () => {
        await server.drainTools();
        daemon.close();
        await state.close();
        await stopped;
      })().catch((error: Error) => {
        log(`shutdown failed: ${error.message}`);
        process.exitCode = 1;
      });
    });
  }
}

main().catch((error: Error) => {
  log(`startup failed: ${error.message}`);
  process.exit(1);
});
