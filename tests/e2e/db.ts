// Moment — the E2E suite's own bookkeeping against the real Supabase project.
//
// Two jobs, both done with the service_role key from `.env.local` (node side only, never a
// browser; the key never enters the repo):
//
//   1. `clearRateEvents()` — the per-IP rate limits are 5 posts/hour and 20 reports/hour and every
//      local request hashes to the same address, so a repeated `npm run verify` would otherwise
//      trip its own limits. Only `rate_events` is cleared; no posted moment is touched.
//   2. `deleteSyntheticMoments()` — removes every moment the suite posted (message prefixed
//      `e2e-smoke`) together with its Storage objects, its reports and its replay error rows, so
//      the public board stays clean even across repeated runs.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/** Every message the suite posts starts with this prefix — it is how teardown finds them. */
export const E2E_MESSAGE_PREFIX = 'e2e-smoke';

function readDotEnvLocal(): Record<string, string> {
  const env: Record<string, string> = {};
  try {
    const text = readFileSync(join(process.cwd(), '.env.local'), 'utf8');
    for (const line of text.split('\n')) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (match) env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    // No .env.local: fall through to the process environment.
  }
  return env;
}

export function adminClient(): SupabaseClient {
  const env = { ...readDotEnvLocal(), ...process.env };
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('E2E needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (.env.local or environment)');
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function clearRateEvents(client: SupabaseClient): Promise<number> {
  const { count } = await client.from('rate_events').select('id', { count: 'exact', head: true });
  const { error } = await client.from('rate_events').delete({ count: 'exact' }).gte('created_at', '1970-01-01T00:00:00Z');
  if (error) throw new Error(`could not clear rate_events: ${error.message}`);
  return count ?? 0;
}

export interface SyntheticCleanup {
  moments: number;
  objects: number;
  reports: number;
  replayErrors: number;
}

export async function deleteSyntheticMoments(client: SupabaseClient): Promise<SyntheticCleanup> {
  const { data: moments, error } = await client
    .from('moments')
    .select('id, snapshot_path, thumbnail_path, raw_inputs');
  if (error) throw new Error(`could not list moments: ${error.message}`);

  const synthetic = (moments ?? []).filter((row) => {
    const message = (row.raw_inputs as { message?: string } | null)?.message ?? '';
    return String(message).startsWith(E2E_MESSAGE_PREFIX);
  });
  const ids = synthetic.map((row) => row.id as string);
  const paths = synthetic
    .flatMap((row) => [row.snapshot_path, row.thumbnail_path])
    .filter((path): path is string => typeof path === 'string' && path.length > 0);

  let reports = 0;
  let replayErrors = 0;
  if (ids.length > 0) {
    const reportsDelete = await client.from('reports').delete({ count: 'exact' }).in('moment_id', ids);
    if (reportsDelete.error) throw new Error(`could not delete reports: ${reportsDelete.error.message}`);
    reports = reportsDelete.count ?? 0;

    const errorsDelete = await client.from('replay_errors').delete({ count: 'exact' }).in('moment_id', ids);
    if (errorsDelete.error) throw new Error(`could not delete replay_errors: ${errorsDelete.error.message}`);
    replayErrors = errorsDelete.count ?? 0;
  }

  // Replay errors posted by the `?forceReplayError=1` hook carry this marker even after the
  // moment row is gone (the column is ON DELETE SET NULL).
  const { data: orphanErrors } = await client.from('replay_errors').select('id, error_text');
  const marked = (orphanErrors ?? []).filter((row) => /forceReplayError/i.test(String(row.error_text ?? '')));
  if (marked.length > 0) {
    const orphanDelete = await client
      .from('replay_errors')
      .delete({ count: 'exact' })
      .in(
        'id',
        marked.map((row) => row.id as number),
      );
    if (orphanDelete.error) throw new Error(`could not delete replay_errors: ${orphanDelete.error.message}`);
    replayErrors += orphanDelete.count ?? 0;
  }

  if (ids.length > 0) {
    const momentDelete = await client.from('moments').delete().in('id', ids);
    if (momentDelete.error) throw new Error(`could not delete moments: ${momentDelete.error.message}`);
  }

  let objects = 0;
  if (paths.length > 0) {
    const storageDelete = await client.storage.from('snapshots').remove(paths);
    if (storageDelete.error) throw new Error(`could not delete snapshots: ${storageDelete.error.message}`);
    objects = storageDelete.data?.length ?? 0;
  }

  return { moments: ids.length, objects, reports, replayErrors };
}
