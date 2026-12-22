import { mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';

mkdirSync('node_modules/.cache', { recursive: true });

await build({
  entryPoints: ['server/wsEntry.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  outfile: 'node_modules/.cache/alphaholdem-ws.mjs',
});

const child = spawn(process.execPath, ['node_modules/.cache/alphaholdem-ws.mjs'], {
  stdio: 'inherit',
});

const shutdown = () => {
  child.kill();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
child.on('exit', (code) => process.exit(code ?? 0));
