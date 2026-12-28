// POST /api/moments/[id]/report
//
// Body: { reason?: string } (max 140 chars). One report per (moment, reporter ip hash): a repeat
// is a no-op that still answers 200 with `already_reported: true`. When a moment reaches 3 total
// reports it is hidden (`moments.hidden = true`) and every public read path stops returning it.

import { NextResponse, type NextRequest } from 'next/server';

import {
  assertHashSalt,
  checkAndRecordRateLimit,
  extractClientIp,
  hashIp,
  isValidUuid,
} from '@/lib/abuse';
import { jsonError, NO_STORE, rateLimited, readJsonBody } from '@/lib/http';
import { getSupabaseAdmin } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const REPORT_REASON_MAX_CHARS = 140;
const DEFAULT_REASON = 'inappropriate';
const AUTO_HIDE_THRESHOLD = 3;

function sanitizeReason(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_REASON;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  const capped = [...cleaned].slice(0, REPORT_REASON_MAX_CHARS).join('');
  return capped || DEFAULT_REASON;
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    assertHashSalt();
  } catch {
    return jsonError(500, 'SERVER_MISCONFIGURED', 'The server is not configured.');
  }

  const supabase = getSupabaseAdmin();
  const ipHash = hashIp(extractClientIp(request));
  const rate = await checkAndRecordRateLimit(supabase, ipHash, 'report');
  if (!rate.allowed) return rateLimited(rate.retryAfterSeconds);

  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return jsonError(404, 'NOT_FOUND', 'Moment not found.');
  }

  const body = await readJsonBody(request);
  if (!body) return jsonError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  const reason = sanitizeReason(body.reason);

  const { data: moment, error: findError } = await supabase
    .from('moments')
    .select('id, hidden')
    .eq('id', id)
    .maybeSingle();
  if (findError) return jsonError(500, 'QUERY_FAILED', 'Could not load that moment.');
  if (!moment) return jsonError(404, 'NOT_FOUND', 'Moment not found.');

  let alreadyReported = false;
  const { error: insertError } = await supabase.from('reports').insert({
    moment_id: id,
    ip_hash: ipHash,
    reason,
  });
  if (insertError) {
    if (insertError.code === '23505') alreadyReported = true;
    else if (insertError.code === '23503') return jsonError(404, 'NOT_FOUND', 'Moment not found.');
    else return jsonError(500, 'REPORT_FAILED', 'Could not record that report.');
  }

  const { count, error: countError } = await supabase
    .from('reports')
    .select('id', { count: 'exact', head: true })
    .eq('moment_id', id);
  if (countError) return jsonError(500, 'REPORT_FAILED', 'Could not count reports.');
  const reportCount = count ?? 0;

  let hidden = Boolean((moment as { hidden?: boolean }).hidden);
  if (reportCount >= AUTO_HIDE_THRESHOLD && !hidden) {
    const { error: hideError } = await supabase.from('moments').update({ hidden: true }).eq('id', id);
    if (!hideError) hidden = true;
  }

  return NextResponse.json(
    { reported: true, already_reported: alreadyReported, hidden, report_count: reportCount },
    { headers: { ...NO_STORE } },
  );
}
