// Moment — per-run identity for the isolated E2E suite.
//
// One `test:e2e` invocation is one run: a run id, a per-run IP hash salt (so the run's
// rate-limit rows live in buckets nobody else can collide with), and a state directory that
// holds the ledger of exactly what the run created. The Playwright config resolves this in the
// runner process before it boots the web server, and passes the salt to that server; workers
// and global setup/teardown inherit the same values.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const E2E_STATE_DIR = join(REPO_ROOT, 'test-results', 'e2e');
export const RUN_FILE = join(E2E_STATE_DIR, 'run.json');

export interface RunContext {
  runId: string;
  /** IP_HASH_SALT the app under test runs with for this run. */
  ipHashSalt: string;
  startedAt: string;
  stateDir: string;
  ledgerPath: string;
  sentinelsPath: string;
}

function contextFor(runId: string, ipHashSalt: string, startedAt: string): RunContext {
  return {
    runId,
    ipHashSalt,
    startedAt,
    stateDir: E2E_STATE_DIR,
    ledgerPath: join(E2E_STATE_DIR, 'ledger.json'),
    sentinelsPath: join(E2E_STATE_DIR, 'sentinels.json'),
  };
}

function readRunFile(): { runId?: string; ipHashSalt?: string; startedAt?: string } | null {
  try {
    return JSON.parse(readFileSync(RUN_FILE, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Resolves the run context. The Playwright runner calls this once while loading the config:
 * an existing `E2E_RUN_ID` + `E2E_IP_HASH_SALT` in the environment wins (workers, global setup
 * and teardown, or an operator pinning a run); otherwise a new run is minted and exported to
 * the environment so every child process agrees on it.
 */
export function ensureRunContext(): RunContext {
  const envRunId = process.env.E2E_RUN_ID;
  const envSalt = process.env.E2E_IP_HASH_SALT;
  if (envRunId && envSalt) {
    const saved = readRunFile();
    const startedAt =
      saved && saved.runId === envRunId && saved.startedAt ? saved.startedAt : new Date().toISOString();
    return contextFor(envRunId, envSalt, startedAt);
  }

  mkdirSync(E2E_STATE_DIR, { recursive: true });
  const runId = `e2e-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const ipHashSalt = `moment-e2e-disposable-${runId}`;
  const startedAt = new Date().toISOString();
  if (!existsSync(RUN_FILE) || readRunFile()?.runId !== runId) {
    writeFileSync(RUN_FILE, `${JSON.stringify({ runId, ipHashSalt, startedAt }, null, 2)}\n`);
  }
  process.env.E2E_RUN_ID = runId;
  process.env.E2E_IP_HASH_SALT = ipHashSalt;
  return contextFor(runId, ipHashSalt, startedAt);
}
