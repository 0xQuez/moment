// Moment — abuse and privacy controls (server-side only).
//
// Everything that touches the raw client IP lives in this file and nowhere else. The raw IP is
// never stored, logged or returned: callers only ever see `hashIp(ip)` = sha256(ip + IP_HASH_SALT).
// The visitor cookie is an anonymous first-party id (no accounts), hashed the same way.
//
// This module deliberately imports only `node:crypto`, the self-hosted slur list and the JSON
// import attribute — no `next/server`, no `fetch` — so `tests/abuse.test.mjs` can exercise the
// exact code the routes run.

import { createHash, randomUUID } from 'node:crypto';
import slurList from './slur-list.json' with { type: 'json' };
import type { SupabaseClient } from '@supabase/supabase-js';

// ---------------------------------------------------------------------------
// IP + visitor hashing
// ---------------------------------------------------------------------------

/** First IP in `x-forwarded-for`, then `x-real-ip`, then loopback for local dev. */
export function extractClientIp(request: { headers: { get(name: string): string | null } }): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip');
  if (realIp && realIp.trim()) return realIp.trim();
  return '127.0.0.1';
}

function sha256WithSalt(value: string): string {
  const salt = process.env.IP_HASH_SALT ?? '';
  return createHash('sha256').update(value + salt).digest('hex');
}

/** sha256(ip + IP_HASH_SALT) -> 64 hex chars. The only form of an IP this app ever keeps. */
export function hashIp(ip: string): string {
  return sha256WithSalt(ip);
}

/** sha256(visitorId + IP_HASH_SALT) -> 64 hex chars. Anonymous, no accounts. */
export function hashVisitorId(visitorId: string): string {
  return sha256WithSalt(visitorId);
}

/** Routes call this before hashing: without a salt the hashes are trivially reversible. */
export function assertHashSalt(): void {
  if (!process.env.IP_HASH_SALT) {
    throw new Error('IP_HASH_SALT is not set — refusing to hash IPs without a salt');
  }
}

// ---------------------------------------------------------------------------
// Anonymous visitor cookie (moment_vid)
// ---------------------------------------------------------------------------

export const VISITOR_COOKIE = 'moment_vid';
/** One year, in seconds. */
export const VISITOR_COOKIE_MAX_AGE = 31536000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function newVisitorId(): string {
  return randomUUID();
}

/** Reads `moment_vid` from a raw `cookie` header. Anything that is not a UUID is ignored. */
export function parseVisitorCookie(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== VISITOR_COOKIE) continue;
    let raw = part.slice(eq + 1).trim();
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // Malformed percent-encoding: fall through and validate the raw value.
    }
    return isValidUuid(raw) ? raw : null;
  }
  return null;
}

/** Serialised Set-Cookie value: HttpOnly, SameSite=Lax, Path=/, 1 year, Secure in production. */
export function buildVisitorCookie(visitorId: string, options: { secure?: boolean } = {}): string {
  const secure = options.secure ?? process.env.NODE_ENV === 'production';
  const attrs = [
    `${VISITOR_COOKIE}=${encodeURIComponent(visitorId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${VISITOR_COOKIE_MAX_AGE}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

// ---------------------------------------------------------------------------
// Message filter: length, links, slurs
// ---------------------------------------------------------------------------

export const MESSAGE_MAX_CHARS = 140;

export type MessageRejectionCode = 'EMPTY' | 'TOO_LONG' | 'LINK_BLOCKED' | 'SLUR_BLOCKED';
export type MessageCheckResult =
  | { ok: true; message: string }
  | { ok: false; code: MessageRejectionCode; error: string };

const LEET: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '@': 'a',
  $: 's',
  '!': 'i',
  '|': 'i',
  '+': 't',
};

const listTerms: string[] = (slurList as { terms: string[] }).terms;
// Normalise every stored term with the same function the matcher uses, so a hyphenated entry
// (`neo-nazi`) behaves exactly like its spaced form.
const normalizedTerms = listTerms.map((term) => normalizeForSlurMatch(term)).filter(Boolean);
const slurSingles = new Set(normalizedTerms.filter((t) => !t.includes(' ')));
const slurPhrases = normalizedTerms.filter((t) => t.includes(' ')).map((t) => t.split(' '));

/**
 * Normalisation from docs/research-pins.md §4.4: NFKD + lowercase, strip combining marks and
 * zero-width characters, fold basic leetspeak, turn punctuation into token separators, collapse
 * 3+ repeated letters. Whole-token comparison after this is what keeps `Scunthorpe` / `class` /
 * `grass` quiet.
 */
export function normalizeForSlurMatch(text: string): string {
  let t = text.normalize('NFKD').toLowerCase();
  t = t.replace(/[\u0300-\u036f\u200b-\u200d\ufeff\u00ad]/g, '');
  t = [...t].map((c) => LEET[c] ?? c).join('');
  t = t.replace(/[^a-z0-9]+/g, ' ');
  t = t.replace(/([a-z])\1{2,}/g, '$1');
  return t.trim();
}

/** Whole-token matches against the self-hosted list (singles + 2..3 word phrases). */
export function findSlurs(text: string): string[] {
  const tokens = normalizeForSlurMatch(text).split(' ').filter(Boolean);
  const hits: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (slurSingles.has(tokens[i])) hits.push(tokens[i]);
    for (const phrase of slurPhrases) {
      if (phrase.every((word, j) => tokens[i + j] === word)) hits.push(phrase.join(' '));
    }
  }
  return hits;
}

// Common + high-abuse TLDs. Two-letter TLDs that are everyday English words (`it`, `in`, `is`,
// `to`, `no`, `so`) are left out so a missing space after a full stop is not read as a domain;
// `me` and `ly` stay because `t.me/x` and `bit.ly/x` are the classic shorteners.
const LINK_TLDS = [
  'com', 'net', 'org', 'edu', 'gov', 'mil', 'int', 'info', 'biz', 'name', 'pro', 'mobi', 'asia',
  'io', 'co', 'ai', 'app', 'dev', 'gg', 'ly', 'me', 'tv', 'cc', 'ws', 'fm', 'am', 'su', 'tk', 'ml',
  'ga', 'cf', 'gq', 'xyz', 'top', 'icu', 'buzz', 'club', 'fun', 'space', 'site', 'online', 'shop',
  'store', 'live', 'link', 'click', 'website', 'tech', 'cloud', 'page', 'world', 'today', 'news',
  'blog', 'stream', 'download', 'win', 'bid', 'vip', 'loan', 'men', 'date', 'review', 'party',
  'trade', 'racing', 'cricket', 'faith', 'uk', 'de', 'fr', 'jp', 'au', 'ca', 'us', 'ch', 'nl', 'se',
  'es', 'it', 'pl', 'br', 'in', 'mx', 'ar', 'kr', 'tw', 'hk', 'sg', 'nz', 'za', 'tr', 'ir', 'pk',
  'id', 'ph', 'vn', 'th', 'ua', 'kz', 'ru', 'cn', 'be', 'at', 'cz', 'eu', 'pt', 'gr', 'il', 'sa',
  'ae', 'eg', 'ng', 'ke', 'fi', 'dk', 'no', 'onion',
];

const DOMAIN_LINK_RE = new RegExp(
  `\\b(?:[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]{0,61}[\\p{L}\\p{N}])?\\.)+(?:${LINK_TLDS.join('|')})\\b`,
  'iu',
);
const SCHEME_RE = /\b[a-z][a-z0-9+.-]*:\/\//i;
const WWW_RE = /\bwww\./i;
const BARE_IPV4_RE = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;

/** True when the text looks like it carries a link, a domain or a bare IPv4 address. */
export function containsLink(text: string): boolean {
  return SCHEME_RE.test(text) || WWW_RE.test(text) || DOMAIN_LINK_RE.test(text) || BARE_IPV4_RE.test(text);
}

/**
 * Trim -> control-char strip -> 1..140 code points -> link check -> slur check.
 * Error text is plain language and never echoes the matched term back.
 */
export function validateAndFilterMessage(raw: unknown): MessageCheckResult {
  const source = typeof raw === 'string' ? raw : '';
  const cleaned = source
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  const length = [...cleaned].length;

  if (length === 0) {
    return { ok: false, code: 'EMPTY', error: 'Write a message to post your moment.' };
  }
  if (length > MESSAGE_MAX_CHARS) {
    return { ok: false, code: 'TOO_LONG', error: `Messages can be up to ${MESSAGE_MAX_CHARS} characters.` };
  }
  if (containsLink(cleaned)) {
    return { ok: false, code: 'LINK_BLOCKED', error: 'Links are not allowed in a moment message.' };
  }
  if (findSlurs(cleaned).length > 0) {
    return { ok: false, code: 'SLUR_BLOCKED', error: 'That message contains language we can’t post.' };
  }
  return { ok: true, message: cleaned };
}

// ---------------------------------------------------------------------------
// Rate limits (rolling window, recorded in rate_events)
// ---------------------------------------------------------------------------

export type RateLimitAction = 'post' | 'load' | 'report';

export const RATE_LIMITS: Record<RateLimitAction, { max: number; windowSeconds: number }> = {
  post: { max: 5, windowSeconds: 60 * 60 },
  load: { max: 60, windowSeconds: 60 },
  report: { max: 20, windowSeconds: 60 * 60 },
};

export type RateLimitResult =
  | { allowed: true; remaining: number; degraded?: boolean }
  | { allowed: false; retryAfterSeconds: number; limit: number; windowSeconds: number }
  | { allowed: false; unavailable: true };

/** True when the limiter could not be reached and the caller must refuse the write. */
export function isLimiterUnavailable(
  result: RateLimitResult,
): result is { allowed: false; unavailable: true } {
  return result.allowed === false && 'unavailable' in result;
}

/**
 * What to answer when the limiter itself cannot run. Page loads fail open (`degraded: true`) so
 * a database hiccup never blanks the artwork; every write — posts, reports and error reports —
 * fails closed: an action the server could not count is an action it does not take.
 */
function limiterOutage(action: RateLimitAction): RateLimitResult {
  if (action === 'load') return { allowed: true, remaining: 0, degraded: true };
  return { allowed: false, unavailable: true };
}

function normalizeRetryAfter(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.ceil(n);
}

/**
 * Counts the caller's events in the rolling window and records a new one when allowed — in ONE
 * transaction, `public.check_rate_limit` (supabase/migrations/0002_atomic_rate_and_report.sql).
 * The function takes a transaction-scoped advisory lock per (ip_hash, action), so a burst of
 * concurrent requests serializes and can never overshoot the cap: either the event is counted
 * and recorded together or nothing happens.
 *
 * When the limiter cannot be reached at all: `load` fails open (`degraded: true`, the page must
 * still render); `post` and `report` fail closed (`{ allowed: false, unavailable: true }`) and
 * the routes answer 503 — moderation and posting do not run on an uncounted request.
 */
export async function checkAndRecordRateLimit(
  supabase: SupabaseClient,
  ipHash: string,
  action: RateLimitAction,
): Promise<RateLimitResult> {
  const { max, windowSeconds } = RATE_LIMITS[action];

  let data: unknown = null;
  let failed = false;
  try {
    const response = await supabase.rpc('check_rate_limit', {
      p_ip_hash: ipHash,
      p_action: action,
      p_max: max,
      p_window_seconds: windowSeconds,
    });
    data = response.data;
    failed = Boolean(response.error);
  } catch {
    failed = true;
  }
  if (failed || !data || typeof data !== 'object' || Array.isArray(data)) return limiterOutage(action);

  const row = data as Record<string, unknown>;
  if (row.allowed === false) {
    return {
      allowed: false,
      retryAfterSeconds: normalizeRetryAfter(row.retry_after_seconds, windowSeconds),
      limit: max,
      windowSeconds,
    };
  }
  if (row.allowed === true) {
    const remaining = Number(row.remaining);
    return { allowed: true, remaining: Number.isFinite(remaining) ? Math.max(0, Math.floor(remaining)) : 0 };
  }
  return limiterOutage(action);
}
