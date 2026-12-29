// GET /api/world?city=&clock=
//
// Returns everything the `/` page needs to build a moment before the visitor types anything:
// the locked world inputs (place, local clock, weather, moon, season, rare-trait preview) and the
// caller's own previously posted moments. Also mints the anonymous `moment_vid` cookie on the
// first visit. Rate limited to 60 page loads per minute per IP hash.

import { NextResponse, type NextRequest } from 'next/server';

import { computeMoonPhase, computeSeason } from '@/engine/astro.js';
import { computeRareTraits } from '@/engine/gen-v1.js';
import {
  assertHashSalt,
  buildVisitorCookie,
  checkAndRecordRateLimit,
  extractClientIp,
  hashIp,
  hashVisitorId,
  newVisitorId,
  parseVisitorCookie,
} from '@/lib/abuse';
import { formatClockHours, hoursFromLocalClock, localClockParts, round4, wrapHours } from '@/lib/clock';
import { resolvePlace } from '@/lib/geo';
import { jsonError, NO_STORE, rateLimited } from '@/lib/http';
import { MOMENT_YOUR_COLUMNS, toYourMoment, type MomentRow, type YourMoment } from '@/lib/moment-record';
import { getSupabaseAdmin } from '@/lib/supabase-server';
import { getWeather } from '@/lib/weather';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** `?clock=` debug override: a finite hour in 0..24, anything else is ignored. */
function parseClockOverride(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 24) return null;
  return parsed;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    assertHashSalt();
  } catch {
    return jsonError(500, 'SERVER_MISCONFIGURED', 'The server is not configured.');
  }

  const supabase = getSupabaseAdmin();
  const ipHash = hashIp(extractClientIp(request));
  const rate = await checkAndRecordRateLimit(supabase, ipHash, 'load');
  if (!rate.allowed) return rateLimited(rate.retryAfterSeconds);

  const url = new URL(request.url);
  const place = resolvePlace((name) => request.headers.get(name), url.searchParams);

  const now = new Date();
  const nowIso = now.toISOString();
  const utcDay = nowIso.slice(0, 10);
  const local = localClockParts(now, place.tz);
  const clockOverride = parseClockOverride(url.searchParams.get('clock'));
  const timeOfDay = round4(clockOverride === null ? hoursFromLocalClock(local) : wrapHours(clockOverride));
  const localTimeLabel = formatClockHours(timeOfDay);

  const weather = await getWeather(place.lat, place.lon);
  const moonPhase = round4(computeMoonPhase(nowIso));
  const season = computeSeason(local.month, place.lat) as string;

  // Preview of the globally-unique flag: is today's (UTC) slot still open?
  let firstOfUtcDayTaken = false;
  try {
    const { data, error } = await supabase
      .from('moments')
      .select('id')
      .eq('created_utc_day', utcDay)
      .contains('flags', { first_of_utc_day: true })
      .limit(1);
    if (!error && Array.isArray(data) && data.length > 0) firstOfUtcDayTaken = true;
  } catch {
    firstOfUtcDayTaken = false; // preview only; POST decides authoritatively
  }

  const rareFlags = computeRareTraits({
    time_of_day: timeOfDay,
    moon_phase: moonPhase,
    weather_code: weather.weather_code,
    rare_flags: { first_of_utc_day: !firstOfUtcDayTaken },
  });

  // Anonymous visitor cookie: mint on first visit, read back on revisits.
  const existingVisitorId = parseVisitorCookie(request.headers.get('cookie'));
  const visitorId = existingVisitorId ?? newVisitorId();
  const isNewVisitor = existingVisitorId === null;

  let yourMoments: YourMoment[] = [];
  if (!isNewVisitor) {
    try {
      const { data, error } = await supabase
        .from('moments')
        .select(MOMENT_YOUR_COLUMNS)
        .eq('visitor_hash', hashVisitorId(visitorId))
        .eq('hidden', false)
        .order('created_at', { ascending: false })
        .limit(12);
      if (!error && Array.isArray(data)) {
        yourMoments = (data as MomentRow[]).map(toYourMoment);
      }
    } catch {
      yourMoments = []; // never block the page load on a history query
    }
  }

  const worldInputs = {
    time_of_day: timeOfDay,
    local_time_label: localTimeLabel,
    tz: place.tz,
    temperature_c: weather.temperature_c,
    cloud_cover_pct: weather.cloud_cover_pct,
    rain_mm: weather.rain_mm,
    wind_kph: weather.wind_kph,
    wind_dir_deg: weather.wind_dir_deg,
    weather_code: weather.weather_code,
    city: place.city,
    country: place.country,
    lat: place.lat,
    lon: place.lon,
    moon_phase: moonPhase,
    season,
    rare_flags: rareFlags,
    utc_day: utcDay,
    generated_at: nowIso,
    weather_source: weather.source,
    location_source: place.source,
  };

  const headers: Record<string, string> = { ...NO_STORE };
  if (isNewVisitor) headers['Set-Cookie'] = buildVisitorCookie(visitorId);

  return NextResponse.json({ world_inputs: worldInputs, your_moments: yourMoments }, { headers });
}
