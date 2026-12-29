// POST /api/errors
//
// Client-side replay errors: { moment_id?, generator_version, browser, error_text }.
// Everything is sanitised, truncated and IP-redacted before the insert so a hostile client
// cannot use `replay_errors` as free-form storage — and so free text such as a pasted stack
// trace can never put a raw IP address into the table. Diagnostic codes and messages survive:
// only address literals become `[ip]`. Rate limited with the same 20/hour bucket as reports so
// the table cannot be flooded; a limiter outage fails closed (503). Always answers 202
// { ok: true } once the row is stored.

import { NextResponse, type NextRequest } from 'next/server';

import {
  assertHashSalt,
  checkAndRecordRateLimit,
  extractClientIp,
  hashIp,
  isValidUuid,
} from '@/lib/abuse';
import { jsonError, NO_STORE, rateLimitResponse, readJsonBody } from '@/lib/http';
import { redactIpAddresses } from '@/lib/moderation-text';
import { getSupabaseAdmin } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_GENERATOR_VERSION = 32;
const MAX_BROWSER = 200;
const MAX_ERROR_TEXT = 2000;

function sanitizeText(value: unknown, maxChars: number, keepNewlines: boolean): string {
  if (typeof value !== 'string') return '';
  const withoutControls = keepNewlines
    ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    : value.replace(/[\u0000-\u001F\u007F]/g, ' ');
  const redacted = redactIpAddresses(withoutControls.trim());
  return [...redacted].slice(0, maxChars).join('');
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    assertHashSalt();
  } catch {
    return jsonError(500, 'SERVER_MISCONFIGURED', 'The server is not configured.');
  }

  const supabase = getSupabaseAdmin();
  const ipHash = hashIp(extractClientIp(request));
  const rate = await checkAndRecordRateLimit(supabase, ipHash, 'report');
  if (!rate.allowed) return rateLimitResponse(rate);

  const body = await readJsonBody(request);
  if (!body) return jsonError(400, 'INVALID_JSON', 'Request body must be a JSON object.');

  const errorText = sanitizeText(body.error_text, MAX_ERROR_TEXT, true);
  if (!errorText) return jsonError(400, 'EMPTY_ERROR', 'error_text is required.');

  const generatorVersion = sanitizeText(body.generator_version, MAX_GENERATOR_VERSION, false) || 'unknown';
  const browser = sanitizeText(body.browser, MAX_BROWSER, false) || 'unknown';
  const momentId = isValidUuid(body.moment_id) ? body.moment_id : null;

  const baseRecord = {
    generator_version: generatorVersion,
    browser,
    error_text: errorText,
  };

  let insertError = (
    await supabase.from('replay_errors').insert({ ...baseRecord, moment_id: momentId })
  ).error;

  // A report about a moment that is gone (or was never real) is still useful: keep it unlinked.
  if (insertError && insertError.code === '23503' && momentId !== null) {
    insertError = (
      await supabase.from('replay_errors').insert({ ...baseRecord, moment_id: null })
    ).error;
  }
  if (insertError) return jsonError(500, 'INSERT_FAILED', 'Could not record that error.');

  return NextResponse.json({ ok: true }, { status: 202, headers: { ...NO_STORE } });
}
