// GET  /api/moments?limit=24&cursor=&mine=1  — the public board (seq desc, non-hidden only)
// POST /api/moments                         — freeze and publish one moment
//
// POST body: { raw_inputs, generator_version, snapshot_data_url, thumbnail_data_url }
// The server re-validates everything the browser sent: message (1..140, no links, no slurs),
// generator version, PNG/WebP data URLs and their byte caps, clock/place bounds. It then
// recomputes seed + palette hash + rare traits with the engine, uploads the snapshot and
// thumbnail to Storage, and inserts the frozen row. The only flag the server assigns is
// `first_of_utc_day`, and it is written into `raw_inputs.rare_flags` before the row freezes.

import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';

import { isCurrentGenerator } from '@/engine/registry.js';
import {
  assertHashSalt,
  buildVisitorCookie,
  checkAndRecordRateLimit,
  extractClientIp,
  hashIp,
  hashVisitorId,
  newVisitorId,
  parseVisitorCookie,
  validateAndFilterMessage,
} from '@/lib/abuse';
import { jsonError, NO_STORE, rateLimitResponse, readJsonBody } from '@/lib/http';
import { parseImageDataUrl } from '@/lib/images';
import {
  applyRareFlags,
  deriveMomentIdentity,
  isFirstOfDayConflict,
  MOMENT_PUBLIC_COLUMNS,
  sanitizeRawInputs,
  toPublicMoment,
  type MomentRow,
} from '@/lib/moment-record';
import { getSupabaseAdmin, SNAPSHOTS_BUCKET } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;

function parseLimit(raw: string | null): number {
  if (raw === null || raw.trim() === '') return DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(n)));
}

function parseCursor(raw: string | null): number | null | 'invalid' {
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 'invalid';
  return Math.floor(n);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    assertHashSalt();
  } catch {
    return jsonError(500, 'SERVER_MISCONFIGURED', 'The server is not configured.');
  }

  const supabase = getSupabaseAdmin();
  const url = new URL(request.url);
  const limit = parseLimit(url.searchParams.get('limit'));
  const cursor = parseCursor(url.searchParams.get('cursor'));
  if (cursor === 'invalid') {
    return jsonError(400, 'INVALID_CURSOR', 'The cursor is not a moment sequence number.');
  }

  let query = supabase
    .from('moments')
    .select(MOMENT_PUBLIC_COLUMNS)
    .eq('hidden', false)
    .order('seq', { ascending: false })
    .limit(limit + 1);
  if (cursor !== null) query = query.lt('seq', cursor);

  if (url.searchParams.get('mine') === '1') {
    const visitorId = parseVisitorCookie(request.headers.get('cookie'));
    if (!visitorId) {
      return NextResponse.json({ moments: [], next_cursor: null }, { headers: { ...NO_STORE } });
    }
    query = query.eq('visitor_hash', hashVisitorId(visitorId));
  }

  const { data, error } = await query;
  if (error) return jsonError(500, 'QUERY_FAILED', 'Could not load moments.');

  const rows = (data ?? []) as MomentRow[];
  const page = rows.slice(0, limit);
  const moments = page.map(toPublicMoment);
  const nextCursor = rows.length > limit ? moments[moments.length - 1].seq : null;

  return NextResponse.json({ moments, next_cursor: nextCursor }, { headers: { ...NO_STORE } });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertHashSalt();
  } catch {
    return jsonError(500, 'SERVER_MISCONFIGURED', 'The server is not configured.');
  }

  const supabase = getSupabaseAdmin();
  const ipHash = hashIp(extractClientIp(request));
  const rate = await checkAndRecordRateLimit(supabase, ipHash, 'post');
  if (!rate.allowed) return rateLimitResponse(rate);

  const body = await readJsonBody(request);
  if (!body) return jsonError(400, 'INVALID_JSON', 'Request body must be a JSON object.');

  const version = body.generator_version;
  // New moments can only be created with the current generator: older versions exist so already
  // posted records keep replaying with the code that made them, not as a creation target.
  if (typeof version !== 'string' || !isCurrentGenerator(version)) {
    return jsonError(400, 'UNSUPPORTED_GENERATOR_VERSION', 'New moments must use the current generator version.');
  }

  const rawInputsInput = body.raw_inputs;
  if (!rawInputsInput || typeof rawInputsInput !== 'object' || Array.isArray(rawInputsInput)) {
    return jsonError(400, 'INVALID_RAW_INPUTS', 'raw_inputs must be an object.');
  }

  const messageCheck = validateAndFilterMessage((rawInputsInput as Record<string, unknown>).message);
  if (!messageCheck.ok) {
    return jsonError(400, messageCheck.code, messageCheck.error);
  }

  const snapshot = parseImageDataUrl(body.snapshot_data_url, 'snapshot');
  if (!snapshot.ok) return jsonError(400, snapshot.code, snapshot.error);
  const thumbnail = parseImageDataUrl(body.thumbnail_data_url, 'thumbnail');
  if (!thumbnail.ok) return jsonError(400, thumbnail.code, thumbnail.error);

  const visitorCookie = parseVisitorCookie(request.headers.get('cookie'));
  const visitorId = visitorCookie ?? newVisitorId();
  const isNewVisitor = visitorCookie === null;
  const visitorHash = hashVisitorId(visitorId);

  const baseRaw = sanitizeRawInputs(rawInputsInput, messageCheck.message, version);
  const utcDay = new Date().toISOString().slice(0, 10);
  const id = randomUUID();
  const snapshotPath = `${id}/full.${snapshot.ext}`;
  const thumbnailPath = `${id}/thumb.${thumbnail.ext}`;

  // Images first, keyed by the id we will insert with: a row never points at missing objects.
  const fullUpload = await supabase.storage.from(SNAPSHOTS_BUCKET).upload(snapshotPath, snapshot.buffer, {
    contentType: snapshot.contentType,
    cacheControl: '31536000',
    upsert: false,
  });
  if (fullUpload.error) {
    return jsonError(500, 'STORAGE_FAILED', 'Could not save the snapshot.');
  }
  const thumbUpload = await supabase.storage.from(SNAPSHOTS_BUCKET).upload(thumbnailPath, thumbnail.buffer, {
    contentType: thumbnail.contentType,
    cacheControl: '31536000',
    upsert: false,
  });
  if (thumbUpload.error) {
    await supabase.storage.from(SNAPSHOTS_BUCKET).remove([snapshotPath]);
    return jsonError(500, 'STORAGE_FAILED', 'Could not save the thumbnail.');
  }

  // Try with first_of_utc_day = true; a unique-index race means someone else got today's slot,
  // so retry once with the flag cleared. Seed/palette hash do not depend on rare flags.
  let inserted: MomentRow | null = null;
  for (const candidateFlag of [true, false]) {
    const raw = applyRareFlags(baseRaw, candidateFlag);
    const identity = deriveMomentIdentity(raw, version);
    const record = {
      id,
      seed: identity.seed,
      palette_hash: identity.paletteHash,
      raw_inputs: raw,
      generator_version: version,
      flags: identity.flags,
      snapshot_path: snapshotPath,
      thumbnail_path: thumbnailPath,
      city: raw.city,
      local_time: raw.local_time_label,
      tz: raw.tz,
      visitor_hash: visitorHash,
      created_utc_day: utcDay,
    };

    const { data, error } = await supabase.from('moments').insert(record).select('*').single();
    if (!error && data) {
      inserted = data as MomentRow;
      break;
    }
    // Only a first_of_utc_day unique-index conflict is retryable; anything else is fatal.
    if (isFirstOfDayConflict(error) && candidateFlag) continue;
    break;
  }

  if (!inserted) {
    await supabase.storage.from(SNAPSHOTS_BUCKET).remove([snapshotPath, thumbnailPath]);
    // Never log identifiers (ip hash, visitor hash) or the raw row.
    return jsonError(500, 'INSERT_FAILED', 'Could not save your moment.');
  }

  const moment = toPublicMoment(inserted);
  const headers: Record<string, string> = { ...NO_STORE };
  if (isNewVisitor) headers['Set-Cookie'] = buildVisitorCookie(visitorId);

  return NextResponse.json(
    { ok: true, id: moment.id, seq: moment.seq, stamp: moment.stamp, moment },
    { status: 201, headers },
  );
}
