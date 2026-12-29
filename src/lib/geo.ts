// Moment — where the visitor is, without asking them.
//
// Order: `?city=` override (recognised names from the weather city table, for dev/tests) ->
// Vercel geo headers (`x-vercel-ip-*`, percent-decoded) -> Dania Beach fallback. No browser
// geolocation prompt, ever. Headers are only trusted for display/seed inputs, never for auth.

import { findCityOverride } from './weather';

export interface Place {
  city: string;
  country: string;
  lat: number;
  lon: number;
  tz: string;
  source: 'city_override' | 'geo_headers' | 'fallback';
}

export const FALLBACK_PLACE: Place = Object.freeze({
  city: 'Dania Beach',
  country: 'US',
  lat: 26.0523,
  lon: -80.1439,
  tz: 'America/New_York',
  source: 'fallback',
});

/** `x-vercel-ip-city` is percent-encoded RFC 3986. Never throws on malformed encodings. */
export function decodeGeoCity(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  // eslint-disable-next-line no-control-regex
  decoded = decoded.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!decoded || /^unknown$/i.test(decoded)) return null;
  return [...decoded].slice(0, 80).join('');
}

function parseLatLon(raw: string | null | undefined, min: number, max: number): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'unknown') return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function sanitizeCountry(raw: string | null | undefined): string {
  if (!raw) return '';
  const cleaned = raw.trim().toUpperCase();
  return /^[A-Z]{2,3}$/.test(cleaned) ? cleaned : '';
}

/**
 * Resolve the place for one request. `getHeader` is the request's header reader and
 * `searchParams` the URL query string.
 */
export function resolvePlace(
  getHeader: (name: string) => string | null,
  searchParams: URLSearchParams,
): Place {
  const override = findCityOverride(searchParams.get('city'));
  if (override) {
    return {
      city: override.city,
      country: override.country,
      lat: override.lat,
      lon: override.lon,
      tz: override.tz,
      source: 'city_override',
    };
  }

  const headerCity = decodeGeoCity(getHeader('x-vercel-ip-city'));
  if (headerCity) {
    const lat = parseLatLon(getHeader('x-vercel-ip-latitude'), -90, 90);
    const lon = parseLatLon(getHeader('x-vercel-ip-longitude'), -180, 180);
    const headerTz = getHeader('x-vercel-ip-timezone')?.trim() ?? '';
    const headerCountry = sanitizeCountry(getHeader('x-vercel-ip-country'));

    // City table match covers a header city with incomplete coordinates/timezone.
    const known = findCityOverride(headerCity);
    if (known && (lat === null || lon === null || !headerTz)) {
      return {
        city: headerCity,
        country: headerCountry || known.country,
        lat: known.lat,
        lon: known.lon,
        tz: known.tz,
        source: 'geo_headers',
      };
    }
    if (lat !== null && lon !== null && headerTz) {
      return {
        city: headerCity,
        country: headerCountry,
        lat,
        lon,
        tz: headerTz,
        source: 'geo_headers',
      };
    }
  }

  return { ...FALLBACK_PLACE };
}
