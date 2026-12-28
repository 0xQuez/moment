// Moment — weather from Open-Meteo (no API key, server-side only) + the `?city=` test table.
//
// Reliability rules (docs/research-pins.md §2.5):
//   - one request per visitor page load, server-side only
//   - 10 minute in-memory TTL keyed by round(lat, 1)/round(lon, 1); concurrent visitors to the
//     same city share one in-flight request, so 100 visitors in one city = 1 Open-Meteo call
//   - 2.5 s timeout; on a non-200, timeout, 429 or a bad payload, fall back to the last good
//     reading (stale) or to neutral defaults — `/` must never fail because of a third party
//   - failures are cached for 60 s too, so an outage does not turn into one timeout per visitor
//
// `raw_inputs` freezes the numbers at post time; weather is never re-fetched for replay.

export interface WeatherSnapshot {
  temperature_c: number;
  cloud_cover_pct: number;
  rain_mm: number;
  wind_kph: number;
  wind_dir_deg: number;
  weather_code: number;
  source: WeatherSource;
}

export type WeatherSource = 'live' | 'cache' | 'stale' | 'fallback';

export const OPEN_METEO_ENDPOINT = 'https://api.open-meteo.com/v1/forecast';
export const OPEN_METEO_CURRENT_FIELDS =
  'temperature_2m,cloud_cover,rain,wind_speed_10m,wind_direction_10m,weather_code';
export const WEATHER_TIMEOUT_MS = 2500;
export const WEATHER_TTL_MS = 10 * 60 * 1000;
export const WEATHER_FAILURE_TTL_MS = 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

/** Neutral defaults used when Open-Meteo is unreachable and nothing is cached yet. */
export const FALLBACK_WEATHER = Object.freeze({
  temperature_c: 18,
  cloud_cover_pct: 0,
  rain_mm: 0,
  wind_kph: 0,
  wind_dir_deg: 0,
  weather_code: 0,
});

export interface CityOverride {
  city: string;
  country: string;
  lat: number;
  lon: number;
  tz: string;
}

/** Deterministic place/clock/timezone overrides for dev, tests and demos (`?city=Tokyo`). */
export const CITY_OVERRIDES: readonly CityOverride[] = Object.freeze([
  { city: 'Dania Beach', country: 'US', lat: 26.0523, lon: -80.1439, tz: 'America/New_York' },
  { city: 'Tokyo', country: 'JP', lat: 35.6762, lon: 139.6503, tz: 'Asia/Tokyo' },
  { city: 'Reykjavik', country: 'IS', lat: 64.1466, lon: -21.9426, tz: 'Atlantic/Reykjavik' },
  { city: 'London', country: 'GB', lat: 51.5072, lon: -0.1276, tz: 'Europe/London' },
  { city: 'New York', country: 'US', lat: 40.7128, lon: -74.006, tz: 'America/New_York' },
  { city: 'San Francisco', country: 'US', lat: 37.7749, lon: -122.4194, tz: 'America/Los_Angeles' },
  { city: 'Sydney', country: 'AU', lat: -33.8688, lon: 151.2093, tz: 'Australia/Sydney' },
  { city: 'Buenos Aires', country: 'AR', lat: -34.6037, lon: -58.3816, tz: 'America/Argentina/Buenos_Aires' },
  { city: 'Cairo', country: 'EG', lat: 30.0444, lon: 31.2357, tz: 'Africa/Cairo' },
  { city: 'Seattle', country: 'US', lat: 47.6062, lon: -122.3321, tz: 'America/Los_Angeles' },
  { city: 'Lisbon', country: 'PT', lat: 38.7223, lon: -9.1393, tz: 'Europe/Lisbon' },
  { city: 'Melbourne', country: 'AU', lat: -37.8136, lon: 144.9631, tz: 'Australia/Melbourne' },
]);

function normalizeQuery(value: string): string {
  return value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Match `?city=` against CITY_OVERRIDES: "Tokyo", "tokyo", "Tokyo, JP" all resolve; an unknown
 * name returns null so the caller falls through to geo headers / the fallback.
 */
export function findCityOverride(query: string | null | undefined): CityOverride | null {
  if (typeof query !== 'string') return null;
  const normalized = normalizeQuery(query);
  if (!normalized || normalized.length > 80) return null;
  const [namePart, countryPart] = normalized.split(',').map((s) => s.trim());
  if (!namePart) return null;
  for (const entry of CITY_OVERRIDES) {
    if (normalizeQuery(entry.city) !== namePart) continue;
    if (countryPart && countryPart !== entry.country.toLowerCase()) continue;
    return entry;
  }
  return null;
}

// ---------------------------------------------------------------------------
// TTL cache with in-flight de-duplication
// ---------------------------------------------------------------------------

interface CacheEntry {
  /** Last good reading, or null when the last attempt failed and nothing was cached before. */
  value: WeatherSnapshot | null;
  expiresAt: number;
}

const weatherCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<WeatherSnapshot>>();

/** Cache key rounded to ~11 km so one city shares one entry. */
export function weatherCacheKey(lat: number, lon: number): string {
  return `${lat.toFixed(1)},${lon.toFixed(1)}`;
}

/** Test hook: drop every cached reading and in-flight request. */
export function clearWeatherCache(): void {
  weatherCache.clear();
  inflight.clear();
}

function remember(key: string, entry: CacheEntry): void {
  if (weatherCache.size >= MAX_CACHE_ENTRIES && !weatherCache.has(key)) {
    const oldestKey = weatherCache.keys().next().value;
    if (oldestKey !== undefined) weatherCache.delete(oldestKey);
  }
  weatherCache.set(key, entry);
}

function toFiniteNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Parse the Open-Meteo `current` block; null when it is not usable. */
export function parseOpenMeteoWeather(
  payload: unknown,
): Omit<WeatherSnapshot, 'source'> | null {
  const current = (payload as { current?: Record<string, unknown> } | null)?.current;
  if (!current || typeof current !== 'object') return null;
  const temperature = toFiniteNumber(current.temperature_2m);
  if (temperature === null) return null;

  const cloud = toFiniteNumber(current.cloud_cover) ?? FALLBACK_WEATHER.cloud_cover_pct;
  const rain = toFiniteNumber(current.rain) ?? FALLBACK_WEATHER.rain_mm;
  const wind = toFiniteNumber(current.wind_speed_10m) ?? FALLBACK_WEATHER.wind_kph;
  const dir = toFiniteNumber(current.wind_direction_10m) ?? FALLBACK_WEATHER.wind_dir_deg;
  const code = toFiniteNumber(current.weather_code) ?? FALLBACK_WEATHER.weather_code;

  return {
    temperature_c: round2(clamp(temperature, -90, 60)),
    cloud_cover_pct: round2(clamp(cloud, 0, 100)),
    rain_mm: round2(Math.max(0, rain)),
    wind_kph: round2(Math.max(0, wind)),
    wind_dir_deg: round2(((dir % 360) + 360) % 360),
    weather_code: Math.round(clamp(code, 0, 99)),
  };
}

function fallbackSnapshot(source: WeatherSource): WeatherSnapshot {
  return { ...FALLBACK_WEATHER, source };
}

async function loadWeather(lat: number, lon: number, key: string): Promise<WeatherSnapshot> {
  try {
    const url =
      `${OPEN_METEO_ENDPOINT}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      `&current=${OPEN_METEO_CURRENT_FIELDS}&timezone=auto`;
    const response = await fetch(url, {
      signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`open-meteo HTTP ${response.status}`);
    const parsed = parseOpenMeteoWeather(await response.json());
    if (!parsed) throw new Error('open-meteo: unexpected payload');
    const live: WeatherSnapshot = { ...parsed, source: 'live' };
    remember(key, { value: live, expiresAt: Date.now() + WEATHER_TTL_MS });
    return live;
  } catch {
    const now = Date.now();
    const previous = weatherCache.get(key);
    if (previous?.value) {
      remember(key, { value: previous.value, expiresAt: now + WEATHER_FAILURE_TTL_MS });
      return { ...previous.value, source: 'stale' };
    }
    remember(key, { value: null, expiresAt: now + WEATHER_FAILURE_TTL_MS });
    return fallbackSnapshot('fallback');
  }
}

/**
 * Current weather for lat/lon. Never throws: resolves to a live reading, a cached one, the last
 * good reading, or the neutral fallback. `source` says which.
 */
export async function getWeather(lat: number, lon: number): Promise<WeatherSnapshot> {
  const key = weatherCacheKey(lat, lon);
  const cached = weatherCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value ? { ...cached.value, source: 'cache' } : fallbackSnapshot('fallback');
  }
  const pending = inflight.get(key);
  if (pending) {
    return { ...(await pending), source: 'cache' };
  }
  const request = loadWeather(lat, lon, key);
  inflight.set(key, request);
  try {
    return await request;
  } finally {
    inflight.delete(key);
  }
}
