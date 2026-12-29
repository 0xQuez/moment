#!/usr/bin/env node
// Moment — run a command against a disposable E2E backend, then throw the backend away.
//
//   node scripts/e2e-isolated.mjs                       # same as `npm run test:e2e`
//   node scripts/e2e-isolated.mjs -- npm run verify     # unit + build + the isolated E2E suite
//   node scripts/e2e-isolated.mjs -- npx playwright test tests/e2e/smoke.spec.ts
//
// Boots `scripts/e2e-backend.mjs` (fresh PostgreSQL cluster + PostgREST + storage edge), exports
// the disposable backend as `E2E_BACKEND=disposable` + `SUPABASE_URL` / `SUPABASE_ANON_KEY` /
// `SUPABASE_SERVICE_ROLE_KEY`, runs the command with that environment, and tears the backend
// down. The E2E gate refuses to run without `E2E_BACKEND=disposable`, so nothing here can ever
// point at the shared project by accident.

import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const separator = process.argv.indexOf('--');
const command = separator === -1 ? ['npm', 'run', 'test:e2e'] : process.argv.slice(separator + 1);
if (command.length === 0) {
  console.error('e2e-isolated: nothing to run (pass the command after `--`)');
  process.exit(2);
}

const backend = spawn(process.execPath, [join(ROOT, 'scripts', 'e2e-backend.mjs')], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'inherit'],
});

let ready = null;
let stdoutBuffer = '';
backend.stdout.on('data', (chunk) => {
  stdoutBuffer += chunk.toString('utf8');
  const marker = 'E2E_BACKEND_READY ';
  const index = stdoutBuffer.indexOf(marker);
  if (ready || index === -1) return;
  const line = stdoutBuffer.slice(index + marker.length).split('\n')[0];
  try {
    ready = JSON.parse(line);
  } catch (error) {
    console.error(`e2e-isolated: could not parse backend info: ${String(error)}`);
  }
});

const startedAt = Date.now();
const timeout = setTimeout(() => {
  if (ready) return;
  console.error('e2e-isolated: backend did not become ready in 60 s');
  backend.kill('SIGTERM');
  process.exit(1);
}, 60_000);

function stopBackend() {
  return new Promise((resolveStop) => {
    if (backend.exitCode !== null) {
      resolveStop();
      return;
    }
    backend.once('exit', () => resolveStop());
    backend.kill('SIGTERM');
    setTimeout(() => {
      if (backend.exitCode === null) backend.kill('SIGKILL');
      resolveStop();
    }, 10_000);
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void stopBackend().then(() => process.exit(130));
  });
}

async function main() {
  while (!ready) {
    if (backend.exitCode !== null) {
      console.error('e2e-isolated: backend exited before it was ready');
      process.exit(1);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  clearTimeout(timeout);
  const env = {
    ...process.env,
    E2E_BACKEND: 'disposable',
    E2E_BACKEND_URL: ready.url,
    SUPABASE_URL: ready.url,
    SUPABASE_ANON_KEY: ready.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: ready.serviceRoleKey,
  };
  console.error(`e2e-isolated: backend ready at ${ready.url} in ${Date.now() - startedAt} ms`);
  const child = spawn(command[0], command.slice(1), { cwd: ROOT, env, stdio: 'inherit' });
  const code = await new Promise((resolveExit) => {
    child.once('exit', (exitCode, signal) => resolveExit(exitCode ?? (signal ? 1 : 0)));
    child.once('error', () => resolveExit(127));
  });
  await stopBackend();
  process.exit(code);
}

main().catch(async (error) => {
  console.error(`e2e-isolated: ${error instanceof Error ? error.stack : String(error)}`);
  await stopBackend();
  process.exit(1);
});
