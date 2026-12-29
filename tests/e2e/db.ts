// Moment — the E2E suite's bookkeeping against a DISPOSABLE backend.
//
// The suite used to run against the shared Supabase project and clean up by deleting every
// `rate_events` row and every moment whose message carried a marker (`e2e-smoke`). That could
// take unrelated rows with it and silently changed shared state. The rules now:
//
//   1. WRITE TESTS ONLY RUN AGAINST AN EXPLICITLY DISPOSABLE BACKEND. `assertDisposableBackend`
//      refuses to run unless `E2E_BACKEND=disposable` is set and the target is not the shared
//      project configured in `.env.local`. `scripts/e2e-isolated.mjs` boots a throwaway local
//      PostgreSQL + PostgREST + storage edge and sets those variables for one run.
//   2. NOTHING IS FOUND BY SEARCHING. Every row and Storage object the run creates is recorded
//      in a per-run ledger by its exact id / key / ip hash, and teardown deletes exactly those.
//      There are no whole-table deletes and no prefix/marker scans anywhere.
//   3. UNRELATED DATA IS PROVED TO SURVIVE. Global setup seeds a sentinel set — a moment whose
//      message deliberately starts with `e2e-smoke` (the old marker), its Storage objects, a
//      report, a replay error and a rate event in another bucket — and teardown asserts all of
//      it is untouched before removing the sentinels by their exact ids.
//   4. THE v1.0.0 COMPATIBILITY GATE ALWAYS RUNS. The three pinned legacy records live in
//      `tests/fixtures/legacy-v1` and are seeded (and checked) by exact id; the gate never
//      skips because a page happened not to include an old post.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { getGenerator } from '../../src/engine/registry.js';
import { REPO_ROOT, ensureRunContext, type RunContext } from './run-context';

export const SNAPSHOTS_BUCKET = 'snapshots';
export const AUTO_HIDE_THRESHOLD = 3;
/** Message prefix the smoke spec uses for the moments it posts (no longer a cleanup selector). */
export const E2E_MESSAGE_PREFIX = 'e2e-smoke';

/** The shared production project's ref — never a valid E2E target, whatever the env says. */
const SHARED_PROJECT_RE = /jnrlmjwlnxjamhikhtxz/i;

function readDotEnvLocal(): Record<string, string> {
  const env: Record<string, string> = {};
  try {
    const text = readFileSync(join(REPO_ROOT, '.env.local'), 'utf8');
    for (const line of text.split('\n')) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (match) env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    // No .env.local (CI): the environment alone decides.
  }
  return env;
}

const normalizeUrl = (value: string): string => value.replace(/\/+$/, '').toLowerCase();

export interface DisposableBackend {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

/**
 * The write-test gate. Throws with instructions unless the environment explicitly names a
 * disposable backend that is not the shared project. Called by the Playwright config (so a
 * stray `npx playwright test` fails before the web server boots), by global setup/teardown and
 * by every helper below.
 */
export function assertDisposableBackend(env: NodeJS.ProcessEnv = process.env): DisposableBackend {
  const fail = (reason: string): never => {
    throw new Error(
      [
        `Refusing to run the Moment E2E write tests: ${reason}`,
        '',
        'The suite writes moments, reports, replay errors, storage objects and rate events.',
        'It only runs against an explicitly disposable backend, never the shared project.',
        '',
        'Run it against a fresh local one (PostgreSQL + PostgREST on PATH):',
        '  node scripts/e2e-isolated.mjs                      # npm run test:e2e',
        '  node scripts/e2e-isolated.mjs -- npm run verify    # unit + build + isolated e2e',
        '',
        'Or point the environment at your own throwaway backend and say so explicitly:',
        '  E2E_BACKEND=disposable SUPABASE_URL=... SUPABASE_ANON_KEY=... \\',
        '  SUPABASE_SERVICE_ROLE_KEY=... npm run test:e2e',
      ].join('\n'),
    );
  };

  if (env.E2E_BACKEND !== 'disposable') {
    fail('E2E_BACKEND is not set to "disposable".');
  }
  const url = env.SUPABASE_URL;
  const anonKey = env.SUPABASE_ANON_KEY;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceRoleKey) {
    fail('SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY must all be set in the environment.');
  }
  const backend = { url: url as string, anonKey: anonKey as string, serviceRoleKey: serviceRoleKey as string };

  const shared = readDotEnvLocal();
  if (shared.SUPABASE_URL && normalizeUrl(shared.SUPABASE_URL) === normalizeUrl(backend.url)) {
    fail('SUPABASE_URL is the shared project from .env.local. Point it at a disposable backend instead.');
  }
  if (shared.SUPABASE_SERVICE_ROLE_KEY && shared.SUPABASE_SERVICE_ROLE_KEY === backend.serviceRoleKey) {
    fail('SUPABASE_SERVICE_ROLE_KEY is the shared project key from .env.local.');
  }
  if (SHARED_PROJECT_RE.test(backend.url) || SHARED_PROJECT_RE.test(backend.serviceRoleKey)) {
    fail('the target is the shared `moment` project.');
  }
  return backend;
}

export function adminClient(): SupabaseClient {
  const backend = assertDisposableBackend();
  return createClient(backend.url, backend.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/**
 * The public-read Storage URL prefix for the configured backend. On the hosted project this is
 * `https://<ref>.supabase.co/storage/v1/object/public/snapshots/`; against the disposable
 * backend it is that backend's own origin — the shape the app builds from `SUPABASE_URL`.
 */
export function publicSnapshotUrlPrefix(): string {
  const { url } = assertDisposableBackend();
  return `${url.replace(/\/+$/, '')}/storage/v1/object/public/${SNAPSHOTS_BUCKET}/`;
}

// ---------------------------------------------------------------------------
// The run ledger: exactly what this run created
// ---------------------------------------------------------------------------

export interface LedgerMoment {
  id: string;
  snapshotPath: string;
  thumbnailPath: string;
  source: string;
}

export interface Ledger {
  runId: string;
  createdAt: string;
  moments: LedgerMoment[];
  /** Extra Storage keys uploaded outside a moment row (exact object keys). */
  storageKeys: string[];
  /** ip_hash buckets the suite knowingly wrote to (besides the derived run bucket). */
  rateHashes: string[];
  /**
   * Moment ids the run filed a replay error against without having posted them — a pinned legacy
   * fixture whose replay the suite deliberately failed. Teardown removes `replay_errors` for the
   * run's own moments and these ids (never the fixtures themselves).
   */
  replayErrorMoments: string[];
}

export function resetLedger(run: RunContext = ensureRunContext()): Ledger {
  const ledger: Ledger = {
    runId: run.runId,
    createdAt: run.startedAt,
    moments: [],
    storageKeys: [],
    rateHashes: [],
    replayErrorMoments: [],
  };
  writeLedger(run, ledger);
  return ledger;
}

export function readLedger(run: RunContext = ensureRunContext()): Ledger {
  if (!existsSync(run.ledgerPath)) return resetLedger(run);
  const ledger = JSON.parse(readFileSync(run.ledgerPath, 'utf8')) as Ledger;
  if (ledger.runId !== run.runId) {
    throw new Error(`E2E ledger belongs to run ${ledger.runId}, not ${run.runId}: refusing to clean up another run`);
  }
  ledger.replayErrorMoments ??= [];
  return ledger;
}

/** Records that the run filed a replay error against a record it did not post (e.g. a fixture). */
export function trackReplayError(momentId: string): void {
  const run = ensureRunContext();
  const ledger = readLedger(run);
  if (ledger.replayErrorMoments.includes(momentId)) return;
  ledger.replayErrorMoments.push(momentId);
  writeLedger(run, ledger);
}

export function writeLedger(run: RunContext, ledger: Ledger): void {
  mkdirSync(run.stateDir, { recursive: true });
  writeFileSync(run.ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
}

function storageKeyFromUrl(url: string): string {
  const marker = `/storage/v1/object/public/${SNAPSHOTS_BUCKET}/`;
  const index = url.indexOf(marker);
  if (index === -1) {
    throw new Error(`E2E helper expected a public snapshot URL, got ${url}`);
  }
  return url
    .slice(index + marker.length)
    .split('/')
    .map((segment) => decodeURIComponent(segment))
    .join('/');
}

/** Records a moment the run posted: its exact id and its exact two Storage keys. */
export function trackMoment(
  moment: { id: string; snapshot_url: string; thumbnail_url: string },
  source: string,
): void {
  const run = ensureRunContext();
  const ledger = readLedger(run);
  if (ledger.moments.some((entry) => entry.id === moment.id)) return;
  ledger.moments.push({
    id: moment.id,
    snapshotPath: storageKeyFromUrl(moment.snapshot_url),
    thumbnailPath: storageKeyFromUrl(moment.thumbnail_url),
    source,
  });
  writeLedger(run, ledger);
}

export function trackStorageKey(key: string): void {
  const run = ensureRunContext();
  const ledger = readLedger(run);
  if (!ledger.storageKeys.includes(key)) {
    ledger.storageKeys.push(key);
    writeLedger(run, ledger);
  }
}

/** Records the ip_hash bucket a deliberate `x-forwarded-for` client ip maps to for this run. */
export function runIpHash(clientIp: string): string {
  const run = ensureRunContext();
  const hash = createHash('sha256').update(`${clientIp}${run.ipHashSalt}`).digest('hex');
  const ledger = readLedger(run);
  if (!ledger.rateHashes.includes(hash)) {
    ledger.rateHashes.push(hash);
    writeLedger(run, ledger);
  }
  return hash;
}

/** The ip_hash bucket(s) local requests from this run hash to (socket address forms). */
export function runBucketHashes(): string[] {
  const run = ensureRunContext();
  return ['::1', '127.0.0.1', '::ffff:127.0.0.1'].map((ip) => ipHashFor(ip, run.ipHashSalt));
}

/**
 * Empties the run's own rate buckets (and only those: the derived local bucket plus any bucket a
 * spec deliberately used via `runIpHash`) when a spec needs fresh budget. Never touches the
 * sentinel bucket or any other hash.
 */
export async function resetRunPostBudget(client: SupabaseClient): Promise<number> {
  assertDisposableBackend();
  const run = ensureRunContext();
  const hashes = [...new Set([...runBucketHashes(), ...readLedger(run).rateHashes])];
  return remove(client, 'rate_events', (q) => q.in('ip_hash', hashes));
}

/** sha256(ip + salt) — same formula as `hashIp` in src/lib/abuse.ts. */
export function ipHashFor(clientIp: string, salt: string): string {
  return createHash('sha256').update(`${clientIp}${salt}`).digest('hex');
}

// ---------------------------------------------------------------------------
// Pinned v1.0.0 fixtures (tests/fixtures/legacy-v1)
// ---------------------------------------------------------------------------

export interface LegacyFixture {
  id: string;
  seq: number;
  stamp: string;
  created_at: string;
  seed: string;
  palette_hash: string;
  generator_version: string;
  raw_inputs: Record<string, unknown> & { snapshot_t: number };
  flags: Record<string, boolean>;
  city: string;
  local_time: string;
  tz: string;
  fixture: { snapshot: string; thumbnail: string; snapshot_sha256: string; thumbnail_sha256: string };
}

export const LEGACY_FIXTURE_IDS = [
  'f13b2a9c-e874-458a-bb0a-0b47db9d0e4c',
  '6de7122c-9d5a-40f4-857e-462f182a9bb1',
  '72417f6b-5aaf-485b-b92a-0c262ef3ac8b',
] as const;

export function legacyFixtureDir(id: string): string {
  return join(REPO_ROOT, 'tests', 'fixtures', 'legacy-v1', id);
}

export function readLegacyFixtures(): LegacyFixture[] {
  return LEGACY_FIXTURE_IDS.map((id) =>
    JSON.parse(readFileSync(join(legacyFixtureDir(id), 'record.json'), 'utf8')),
  ) as LegacyFixture[];
}

// ---------------------------------------------------------------------------
// Sentinel set: unrelated data that must survive the whole run
// ---------------------------------------------------------------------------

export interface Sentinels {
  runId: string;
  momentId: string;
  snapshotPath: string;
  thumbnailPath: string;
  reportId: number;
  replayErrorId: number;
  rateEventId: number;
  rateEventHash: string;
  message: string;
  createdAt: string;
}

/** Deliberately starts with the marker the old cleanup searched for. */
export const SENTINEL_MESSAGE = 'e2e-smoke sentinel — unrelated record, must survive the run';
const SENTINEL_RATE_HASH = `a5a5${'0'.repeat(60)}`;

async function insertMomentWithObjects(
  client: SupabaseClient,
  row: {
    id: string;
    seed: string;
    palette_hash: string;
    raw_inputs: unknown;
    generator_version: string;
    flags: unknown;
    snapshot_path: string;
    thumbnail_path: string;
    city: string;
    local_time: string;
    tz: string;
    visitor_hash: string;
    created_utc_day: string;
    created_at?: string;
  },
  snapshotBytes: Buffer,
  thumbnailBytes: Buffer,
): Promise<void> {
  const full = await client.storage
    .from(SNAPSHOTS_BUCKET)
    .upload(row.snapshot_path, snapshotBytes, { contentType: 'image/webp', upsert: false });
  if (full.error) throw new Error(`seed: upload ${row.snapshot_path}: ${full.error.message}`);
  const thumb = await client.storage
    .from(SNAPSHOTS_BUCKET)
    .upload(row.thumbnail_path, thumbnailBytes, { contentType: 'image/webp', upsert: false });
  if (thumb.error) {
    await client.storage.from(SNAPSHOTS_BUCKET).remove([row.snapshot_path]);
    throw new Error(`seed: upload ${row.thumbnail_path}: ${thumb.error.message}`);
  }
  const inserted = await client.from('moments').insert(row).select('id').single();
  if (inserted.error) throw new Error(`seed: insert moment ${row.id}: ${inserted.error.message}`);
}

async function assertEmpty(client: SupabaseClient): Promise<void> {
  for (const table of ['moments', 'reports', 'replay_errors', 'rate_events']) {
    const { count, error } = await client.from(table).select('*', { count: 'exact', head: true });
    if (error) throw new Error(`seed: could not count ${table}: ${error.message}`);
    if ((count ?? 0) > 0) {
      throw new Error(
        `seed: the disposable backend is not empty (${table} has ${count} row(s)). ` +
          'Point the suite at a fresh disposable backend — refusing to touch existing data.',
      );
    }
  }
}

/**
 * Global setup: refuses a non-empty backend, seeds the three pinned v1.0.0 records plus the
 * sentinel set, and writes `sentinels.json` for teardown to verify against.
 */
export async function seedIsolatedBackend(client: SupabaseClient): Promise<{ legacy: number; sentinel: Sentinels }> {
  const run = ensureRunContext();
  assertDisposableBackend();
  await assertEmpty(client);

  const legacy = readLegacyFixtures();
  for (const record of legacy) {
    const snapshotBytes = readFileSync(join(legacyFixtureDir(record.id), record.fixture.snapshot));
    const thumbnailBytes = readFileSync(join(legacyFixtureDir(record.id), record.fixture.thumbnail));
    const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    if (sha(snapshotBytes) !== record.fixture.snapshot_sha256 || sha(thumbnailBytes) !== record.fixture.thumbnail_sha256) {
      throw new Error(`seed: legacy fixture ${record.id} does not match its pinned checksums`);
    }
    await insertMomentWithObjects(
      client,
      {
        id: record.id,
        seed: record.seed,
        palette_hash: record.palette_hash,
        raw_inputs: record.raw_inputs,
        generator_version: record.generator_version,
        flags: record.flags,
        snapshot_path: `${record.id}/full.webp`,
        thumbnail_path: `${record.id}/thumb.webp`,
        city: record.city,
        local_time: record.local_time,
        tz: record.tz,
        visitor_hash: ipHashFor(`legacy-${record.id}`, run.ipHashSalt),
        created_utc_day: record.created_at.slice(0, 10),
        created_at: record.created_at,
      },
      snapshotBytes,
      thumbnailBytes,
    );
  }

  // Sentinel: unrelated to the run in every way the old cleanup did not care about.
  const sentinelId = '5e471e01-0000-4000-8000-000000000001';
  const rawInputs = {
    time_of_day: 13.0,
    local_time_label: '1:00 PM',
    tz: 'UTC',
    temperature_c: 18,
    cloud_cover_pct: 0,
    rain_mm: 0,
    wind_kph: 0,
    wind_dir_deg: 0,
    weather_code: 0,
    city: 'Sentinel City',
    country: 'US',
    lat: 0,
    lon: 0,
    message: SENTINEL_MESSAGE,
    rhythm: { duration_ms: 0, key_intervals_ms: [], backspaces: 0, char_count: SENTINEL_MESSAGE.length },
    moon_phase: 0.25,
    season: 'winter',
    rare_flags: { full_moon: false, local_midnight: false, first_of_utc_day: false, thunderstorm: false },
    snapshot_t: 0,
    device_type: 'desktop',
    dwell_threshold_sec: 20,
    dwell_sec: 0,
  };
  const recipe = getGenerator('v1.1.0').buildRecipe(rawInputs) as { seed: string; paletteHash: string };
  const thumbBytes = readFileSync(join(legacyFixtureDir(LEGACY_FIXTURE_IDS[0]), readLegacyFixtures()[0].fixture.thumbnail));
  await insertMomentWithObjects(
    client,
    {
      id: sentinelId,
      seed: recipe.seed,
      palette_hash: recipe.paletteHash,
      raw_inputs: rawInputs,
      generator_version: 'v1.1.0',
      flags: rawInputs.rare_flags,
      snapshot_path: `${sentinelId}/full.webp`,
      thumbnail_path: `${sentinelId}/thumb.webp`,
      city: rawInputs.city,
      local_time: rawInputs.local_time_label,
      tz: rawInputs.tz,
      visitor_hash: ipHashFor('sentinel-visitor', run.ipHashSalt),
      created_utc_day: '2020-01-01',
    },
    thumbBytes,
    thumbBytes,
  );

  const report = await client
    .from('reports')
    .insert({ moment_id: sentinelId, ip_hash: ipHashFor('sentinel-reporter', run.ipHashSalt), reason: 'sentinel report' })
    .select('id')
    .single();
  if (report.error) throw new Error(`seed: sentinel report: ${report.error.message}`);

  const replayError = await client
    .from('replay_errors')
    .insert({
      moment_id: sentinelId,
      generator_version: 'v1.1.0',
      browser: 'sentinel-browser',
      error_text: 'sentinel replay error (forceReplayError marker, must survive)',
    })
    .select('id')
    .single();
  if (replayError.error) throw new Error(`seed: sentinel replay error: ${replayError.error.message}`);

  const rateEvent = await client
    .from('rate_events')
    .insert({ ip_hash: SENTINEL_RATE_HASH, action: 'post' })
    .select('id')
    .single();
  if (rateEvent.error) throw new Error(`seed: sentinel rate event: ${rateEvent.error.message}`);

  const sentinel: Sentinels = {
    runId: run.runId,
    momentId: sentinelId,
    snapshotPath: `${sentinelId}/full.webp`,
    thumbnailPath: `${sentinelId}/thumb.webp`,
    reportId: Number(report.data.id),
    replayErrorId: Number(replayError.data.id),
    rateEventId: Number(rateEvent.data.id),
    rateEventHash: SENTINEL_RATE_HASH,
    message: SENTINEL_MESSAGE,
    createdAt: new Date().toISOString(),
  };
  mkdirSync(run.stateDir, { recursive: true });
  writeFileSync(run.sentinelsPath, `${JSON.stringify(sentinel, null, 2)}\n`);
  return { legacy: legacy.length, sentinel };
}

export function readSentinels(run: RunContext = ensureRunContext()): Sentinels {
  if (!existsSync(run.sentinelsPath)) {
    throw new Error('E2E sentinels.json is missing — global setup did not run against this backend');
  }
  const sentinels = JSON.parse(readFileSync(run.sentinelsPath, 'utf8')) as Sentinels;
  if (sentinels.runId !== run.runId) {
    throw new Error(`E2E sentinels belong to run ${sentinels.runId}, not ${run.runId}`);
  }
  return sentinels;
}

// ---------------------------------------------------------------------------
// Teardown: delete exactly the run's rows, prove the sentinels survived, then drop the sentinels
// ---------------------------------------------------------------------------

export interface CleanupSummary {
  moments: number;
  storageObjects: number;
  reports: number;
  replayErrors: number;
  rateEvents: number;
  sentinel: 'survived';
  deletedSentinelRows: number;
}

async function count(client: SupabaseClient, table: string, apply: (q: any) => any): Promise<number> {
  const { count: n, error } = await apply(client.from(table).select('*', { count: 'exact', head: true }));
  if (error) throw new Error(`cleanup: count ${table}: ${error.message}`);
  return n ?? 0;
}

async function remove(client: SupabaseClient, table: string, apply: (q: any) => any): Promise<number> {
  const { count: n, error } = await apply(client.from(table).delete({ count: 'exact' }));
  if (error) throw new Error(`cleanup: delete ${table}: ${error.message}`);
  return n ?? 0;
}

/**
 * Deletes the run's rows and Storage objects by exact id/key, asserts the sentinels (and the
 * legacy fixtures) are untouched, asserts nothing else was left behind by the run, and only
 * then removes the sentinel rows by their exact ids.
 */
export async function cleanupRun(client: SupabaseClient): Promise<CleanupSummary> {
  const run = ensureRunContext();
  assertDisposableBackend();
  const ledger = readLedger(run);
  const sentinels = readSentinels(run);

  const momentIds = ledger.moments.map((entry) => entry.id);
  const legacyIds = [...LEGACY_FIXTURE_IDS];
  const runBucketHashes = new Set<string>(ledger.rateHashes);
  // The run's own bucket: local requests hash the socket address the app sees. Every form the
  // local stack can produce is derived from THIS run's salt, so the hashes are unique to it.
  for (const localIp of ['::1', '127.0.0.1', '::ffff:127.0.0.1']) {
    runBucketHashes.add(ipHashFor(localIp, run.ipHashSalt));
  }

  // 1. Reports and replay errors attached to the run's moments (exact moment ids), plus replay
  //    errors the run knowingly filed against a record it did not post (tracked, exact ids).
  let reports = 0;
  let replayErrors = 0;
  if (momentIds.length > 0) {
    reports = await remove(client, 'reports', (q) => q.in('moment_id', momentIds));
  }
  const replayErrorIds = [...new Set([...momentIds, ...ledger.replayErrorMoments])];
  if (replayErrorIds.length > 0) {
    replayErrors = await remove(client, 'replay_errors', (q) => q.in('moment_id', replayErrorIds));
  }

  // 2. The run's rate-limit rows, by exact bucket. Any other hash in the table is not ours.
  const { data: hashRows, error: hashError } = await client.from('rate_events').select('ip_hash');
  if (hashError) throw new Error(`cleanup: read rate_events: ${hashError.message}`);
  const presentHashes = new Set((hashRows ?? []).map((row: { ip_hash: string }) => row.ip_hash));
  const foreignHashes = [...presentHashes].filter((hash) => hash !== sentinels.rateEventHash && !runBucketHashes.has(hash));
  if (foreignHashes.length > 0) {
    throw new Error(
      `cleanup: rate_events holds ${foreignHashes.length} bucket(s) this run did not track (${foreignHashes
        .map((h) => h.slice(0, 12))
        .join(', ')}…). Track the client ip with runIpHash() or stop pointing at a shared backend.`,
    );
  }
  let rateEvents = 0;
  if (runBucketHashes.size > 0) {
    rateEvents = await remove(client, 'rate_events', (q) => q.in('ip_hash', [...runBucketHashes]));
  }

  // 3. The run's moments (exact ids) and their Storage objects (exact keys from the ledger).
  let moments = 0;
  if (momentIds.length > 0) {
    moments = await remove(client, 'moments', (q) => q.in('id', momentIds));
  }
  const keys = [
    ...ledger.moments.flatMap((entry) => [entry.snapshotPath, entry.thumbnailPath]),
    ...ledger.storageKeys,
  ].filter(Boolean);
  let storageObjects = 0;
  if (keys.length > 0) {
    const removed = await client.storage.from(SNAPSHOTS_BUCKET).remove(keys);
    if (removed.error) throw new Error(`cleanup: remove storage objects: ${removed.error.message}`);
    storageObjects = removed.data?.length ?? 0;
  }

  // 4. Prove the sentinel set survived everything above.
  const sentinelMoment = await client
    .from('moments')
    .select('id, hidden, raw_inputs')
    .eq('id', sentinels.momentId)
    .maybeSingle();
  if (sentinelMoment.error) throw new Error(`cleanup: verify sentinel moment: ${sentinelMoment.error.message}`);
  if (!sentinelMoment.data) throw new Error('cleanup: the unrelated sentinel moment was deleted — cleanup is too broad');
  if ((sentinelMoment.data as { raw_inputs: { message?: string } }).raw_inputs?.message !== sentinels.message) {
    throw new Error('cleanup: the sentinel moment was modified');
  }
  const sentinelObject = await fetch(`${assertDisposableBackend().url}/storage/v1/object/public/${SNAPSHOTS_BUCKET}/${sentinels.snapshotPath}`);
  if (!sentinelObject.ok) throw new Error(`cleanup: the sentinel storage object was deleted (HTTP ${sentinelObject.status})`);
  const sentinelReport = await count(client, 'reports', (q) => q.eq('id', sentinels.reportId));
  const sentinelError = await count(client, 'replay_errors', (q) => q.eq('id', sentinels.replayErrorId));
  const sentinelRate = await count(client, 'rate_events', (q) => q.eq('id', sentinels.rateEventId));
  if (sentinelReport !== 1 || sentinelError !== 1 || sentinelRate !== 1) {
    throw new Error(
      `cleanup: sentinel rows damaged (report ${sentinelReport}, replay_error ${sentinelError}, rate_event ${sentinelRate})`,
    );
  }
  assertDisposableBackend();

  // 5. Nothing the run created may be left behind: what remains is exactly the sentinel moment,
  //    the sentinel rows and the three pinned legacy fixtures.
  const remainingMoments = await client.from('moments').select('id');
  if (remainingMoments.error) throw new Error(`cleanup: list remaining moments: ${remainingMoments.error.message}`);
  const unexpectedMoments = (remainingMoments.data ?? [])
    .map((row: { id: string }) => row.id)
    .filter((id: string) => id !== sentinels.momentId && !legacyIds.includes(id as (typeof legacyIds)[number]));
  if (unexpectedMoments.length > 0) {
    throw new Error(`cleanup: ${unexpectedMoments.length} moment(s) created by the run were not tracked in the ledger`);
  }
  const remainingErrors = await count(client, 'replay_errors', (q) => q.neq('id', sentinels.replayErrorId));
  if (remainingErrors !== 0) {
    throw new Error(`cleanup: ${remainingErrors} replay_errors row(s) from the run were not tracked`);
  }
  const remainingReports = await count(client, 'reports', (q) => q.neq('id', sentinels.reportId));
  if (remainingReports !== 0) {
    throw new Error(`cleanup: ${remainingReports} reports row(s) from the run were not tracked`);
  }

  // 6. The sentinels have done their job: remove them by exact id so the backend is empty again.
  let deletedSentinelRows = 0;
  deletedSentinelRows += await remove(client, 'reports', (q) => q.eq('id', sentinels.reportId));
  deletedSentinelRows += await remove(client, 'replay_errors', (q) => q.eq('id', sentinels.replayErrorId));
  deletedSentinelRows += await remove(client, 'rate_events', (q) => q.eq('id', sentinels.rateEventId));
  deletedSentinelRows += await remove(client, 'moments', (q) => q.eq('id', sentinels.momentId));
  const sentinelKeys = [sentinels.snapshotPath, sentinels.thumbnailPath];
  const sentinelStorage = await client.storage.from(SNAPSHOTS_BUCKET).remove(sentinelKeys);
  if (sentinelStorage.error) throw new Error(`cleanup: remove sentinel objects: ${sentinelStorage.error.message}`);
  deletedSentinelRows += sentinelStorage.data?.length ?? 0;
  return {
    moments,
    storageObjects,
    reports,
    replayErrors,
    rateEvents,
    sentinel: 'survived',
    deletedSentinelRows,
  };
}

// ---------------------------------------------------------------------------
// Small helpers for the moderation specs
// ---------------------------------------------------------------------------

/** Empties the run's own rate bucket (and only it) when a spec needs fresh budget. */
export async function resetRunRateBucket(client: SupabaseClient, hashes: string[]): Promise<number> {
  assertDisposableBackend();
  if (hashes.length === 0) return 0;
  return remove(client, 'rate_events', (q) => q.in('ip_hash', hashes));
}

export function runBucketHashFor(clientIp?: string): string {
  const run = ensureRunContext();
  return ipHashFor(clientIp ?? '::1', run.ipHashSalt);
}

export function runSalt(): string {
  return ensureRunContext().ipHashSalt;
}
