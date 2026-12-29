#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const builtUrl = new URL('../dist/src/spike.js', import.meta.url);
const sourcePath = fileURLToPath(new URL('../src/spike.ts', import.meta.url));

if (existsSync(fileURLToPath(builtUrl))) {
  await import(builtUrl.href);
} else if (Boolean(process.features?.typescript)) {
  const res = spawnSync(process.execPath, ['--conditions=source', sourcePath, ...process.argv.slice(2)], {
    stdio: 'inherit',
  });
  process.exit(res.status ?? 1);
} else {
  console.error('Built spike not found at dist/src/spike.js. Run "pnpm build" first on Node.js < 22.18.');
  process.exit(1);
}
