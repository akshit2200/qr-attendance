import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const clientDirectory = join(projectRoot, 'client');
const api = spawn(process.execPath, [join(projectRoot, 'server', 'index.js')], {
  cwd: projectRoot,
  env: process.env,
  stdio: 'inherit',
});
const client = spawn(process.execPath, [join(clientDirectory, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '0.0.0.0'], {
  cwd: clientDirectory,
  env: process.env,
  stdio: 'inherit',
});

let stopping = false;

function stopAll(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  api.kill('SIGTERM');
  client.kill('SIGTERM');
  setTimeout(() => process.exit(exitCode), 250);
}

for (const child of [api, client]) {
  child.on('error', (error) => {
    console.error('Could not start the QR Attend development service:', error.message);
    stopAll(1);
  });
  child.on('exit', (code) => {
    if (!stopping) stopAll(code || 0);
  });
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
