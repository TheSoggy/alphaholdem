import { spawn } from 'node:child_process';

const ws = spawn(process.execPath, ['server/devWsServer.mjs'], {
  stdio: 'inherit',
});
const vite = spawn('npx', ['vite', '--host'], { stdio: 'inherit' });

const cleanup = () => {
  ws.kill();
  vite.kill();
  process.exit(0);
};
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
