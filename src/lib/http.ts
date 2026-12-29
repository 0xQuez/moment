// Moment — shared API response helpers. Keeps error bodies and cache headers in one place.

import { NextResponse } from 'next/server';

/** Every API response is per-visitor: never cache. */
export const NO_STORE: Record<string, string> = { 'Cache-Control': 'no-store' };

/** Error body shape used by every route: `{ ok: false, code, error }`. */
export function jsonError(
  status: number,
  code: string,
  error: string,
  headers?: Record<string, string>,
): NextResponse {
  return NextResponse.json({ ok: false, code, error }, { status, headers: { ...NO_STORE, ...headers } });
}

/** 429 with `Retry-After` (seconds), per the rate-limit contract. */
export function rateLimited(retryAfterSeconds: number): NextResponse {
  const retryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  return NextResponse.json(
    {
      ok: false,
      code: 'RATE_LIMITED',
      error: 'Too many requests. Try again shortly.',
      retry_after_seconds: retryAfter,
    },
    { status: 429, headers: { ...NO_STORE, 'Retry-After': String(retryAfter) } },
  );
}

/**
 * 503 for a write whose rate-limit check could not run at all. Posts, reports and error reports
 * fail closed: an action the server cannot count is an action it does not take. (Page loads fail
 * open instead — see `limiterOutage` in `src/lib/abuse.ts`.)
 */
export function limiterUnavailable(): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      code: 'LIMITER_UNAVAILABLE',
      error: 'Could not check the request limit. Try again shortly.',
    },
    { status: 503, headers: { ...NO_STORE, 'Retry-After': '5' } },
  );
}

/** Maps a refused rate-limit result to its response: 429 for a quota, 503 for a limiter outage. */
export function rateLimitResponse(result: {
  allowed: false;
  retryAfterSeconds?: number;
  unavailable?: true;
}): NextResponse {
  if (result.unavailable === true || typeof result.retryAfterSeconds !== 'number') return limiterUnavailable();
  return rateLimited(result.retryAfterSeconds);
}

/** Reads a JSON body, returning null for an empty or unparseable payload. */
export async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}
