#!/usr/bin/env node
// Moment — read-only exact-ID check of the live v1.0.0 records against the pinned fixtures.
//
// The E2E compatibility gate replays the three pinned v1.0.0 records on the candidate build
// against the disposable backend (tests/e2e/legacy-v1.spec.ts) and never touches the shared
// project. This script is the manual read-only counterpart: it asks the live public API for each
// pinned id by EXACT id (no list scan, no writes) and compares what the live site serves with
// the fixture. A 404 means the owner hid or removed the record — reported, not treated as a
// regression, because the pinned fixtures are what the gate replays.
//
// Run: node scripts/legacy-live-check.mjs [--origin https://moment.quez.tech]

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = join(ROOT, 'tests', 'fixtures', 'legacy-v1');

const originArg = process.argv.indexOf('--origin');
const ORIGIN = (originArg !== -1 ? process.argv[originArg + 1] : process.env.MOMENT_ORIGIN ?? 'https://moment.quez.tech').replace(
  /\/+$/,
  '',
);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

let failures = 0;
const ids = readdirSync(FIXTURE_DIR).sort();

for (const id of ids) {
  const record = JSON.parse(readFileSync(join(FIXTURE_DIR, id, 'record.json'), 'utf8'));
  const response = await fetch(`${ORIGIN}/api/moments/${id}`, { headers: { accept: 'application/json' } });
  if (response.status === 404) {
    console.log(`[legacy-live] ${id} (seq ${record.seq}): not public right now (404) — owner-hidden or removed; the E2E gate still replays the pinned fixture`);
    continue;
  }
  if (!response.ok) {
    console.error(`[legacy-live] ${id}: unexpected HTTP ${response.status}`);
    failures += 1;
    continue;
  }
  const { moment } = await response.json();
  const checks = [
    ['generator_version', moment.generator_version, record.generator_version],
    ['seed', moment.seed, record.seed],
    ['palette_hash', moment.palette_hash, record.palette_hash],
    ['snapshot_t', moment.raw_inputs?.snapshot_t, record.raw_inputs?.snapshot_t],
  ];
  let ok = true;
  for (const [label, actual, expected] of checks) {
    if (actual !== expected) {
      console.error(`[legacy-live] ${id} (seq ${record.seq}): ${label} mismatch — live ${actual}, pinned ${expected}`);
      ok = false;
    }
  }
  const snapshot = await fetch(moment.snapshot_url);
  if (!snapshot.ok) {
    console.error(`[legacy-live] ${id}: stored snapshot answered ${snapshot.status}`);
    ok = false;
  } else {
    const digest = sha256(Buffer.from(await snapshot.arrayBuffer()));
    if (digest !== record.fixture.snapshot_sha256) {
      console.error(`[legacy-live] ${id}: stored snapshot bytes differ from the pinned fixture (${digest.slice(0, 12)}…)`);
      ok = false;
    }
  }
  console.log(`[legacy-live] ${id} (seq ${record.seq}): ${ok ? 'matches the pinned record + snapshot' : 'MISMATCH'}`);
  if (!ok) failures += 1;
}

if (failures > 0) {
  console.error(`[legacy-live] ${failures} record(s) did not match`);
  process.exit(1);
}
console.log('[legacy-live] read-only check complete (no writes)');
