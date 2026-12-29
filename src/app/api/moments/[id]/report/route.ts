// POST /api/moments/[id]/report
//
// Body: { reason?: string } (max 140 chars). One report per (moment, reporter ip hash): a repeat
// is a no-op that still answers 200 with `already_reported: true`. When a moment reaches 3 total
// reports it is hidden (`moments.hidden = true`) and every public read path stops returning it.
//
// The report insert, the count and the hide are ONE transaction: `public.report_moment`
// (supabase/migrations/0002_atomic_rate_and_report.sql). It serializes report writes per moment
// with an advisory lock, so a concurrent burst cannot lose a report or leave a moment visible
// after the third one. If the function fails, nothing was recorded and the route answers 500 —
// there is no success response that papers over a failed hide.
//
// The response is `{ reported, already_reported, hidden }` and never a report count
// (design-spec §6: reporting must not expose counts).

import { NextResponse, type NextRequest } from 'next/server';

import {
  assertHashSalt,
  checkAndRecordRateLimit,
  extractClientIp,
  hashIp,
  isValidUuid,
} from '@/lib/abuse';
import { jsonError, NO_STORE, rateLimitResponse, readJsonBody } from '@/lib/http';
import { sanitizeReportReason } from '@/lib/moderation-text';
import { getSupabaseAdmin } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const AUTO_HIDE_THRESHOLD = 3;

interface ReportMomentResult {
  found?: boolean;
  reported?: boolean;
  already_reported?: boolean;
  hidden?: boolean;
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
  if (!rate.allowed) return rateLimitResponse(rate);

  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return jsonError(404, 'NOT_FOUND', 'Moment not found.');
  }

  const body = await readJsonBody(request);
  if (!body) return jsonError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  const reason = sanitizeReportReason(body.reason);

  const { data, error } = await supabase.rpc('report_moment', {
    p_moment_id: id,
    p_ip_hash: ipHash,
    p_reason: reason,
    p_hide_threshold: AUTO_HIDE_THRESHOLD,
  });
  if (error) return jsonError(500, 'REPORT_FAILED', 'Could not record that report.');

  const result = (data ?? {}) as ReportMomentResult;
  if (result.found !== true || result.reported !== true) {
    return jsonError(404, 'NOT_FOUND', 'Moment not found.');
  }

  return NextResponse.json(
    {
      reported: true,
      already_reported: result.already_reported === true,
      hidden: result.hidden === true,
    },
    { headers: { ...NO_STORE } },
  );
}
