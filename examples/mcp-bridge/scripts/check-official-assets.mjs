import { existsSync, statSync } from 'node:fs';

const binary = process.env.WARPFORGE_BIN;
const fixtures = process.env.WARPFORGE_FIXTURES;
if (!binary || !fixtures) {
  console.error('Official acceptance tests require WARPFORGE_BIN and WARPFORGE_FIXTURES from unmodified Warpforge 0.35.3 assets.');
  process.exit(1);
}
if (!existsSync(binary) || !statSync(binary).isFile()) {
  console.error('WARPFORGE_BIN must name the official Warpforge executable.');
  process.exit(1);
}
if (!existsSync(fixtures) || !statSync(fixtures).isDirectory() || !existsSync(`${fixtures}/mock-acp-workflow.mjs`)) {
  console.error('WARPFORGE_FIXTURES must name the official release source fixture directory containing mock-acp-workflow.mjs.');
  process.exit(1);
}
