// Moment — the frozen moment record: sanitising client `raw_inputs`, deriving the server-side
// identity (seed / palette hash / rare traits), and shaping rows for the public API.

import { computeRareTraits } from '../engine/gen-v1.js';
import { getGenerationConfig, getGenerator } from '../engine/registry.js';
import { formatClockHours, formatStamp, isValidTimeZone, round4, wrapHours } from './clock';
import { versionInputFields } from './generation-inputs';

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export type DeviceType = 'mobile' | 'tablet' | 'desktop';

export interface RareFlags {
  full_moon: boolean;
  local_midnight: boolean;
  first_of_utc_day: boolean;
  thunderstorm: boolean;
}

export interface Rhythm {
  duration_ms: number;
  key_intervals_ms: number[];
  backspaces: number;
  char_count: number;
}

/** Canonical frozen record stored in `moments.raw_inputs`. */
export interface RawInputs {
  time_of_day: number;
  local_time_label: string;
  tz: string;
  temperature_c: number;
  cloud_cover_pct: number;
  rain_mm: number;
  wind_kph: number;
  wind_dir_deg: number;
  weather_code: number;
  city: string;
  country: string;
  lat: number;
  lon: number;
  message: string;
  rhythm: Rhythm;
  moon_phase: number;
  season: Season;
  rare_flags: RareFlags;
  snapshot_t: number;
  /** v1.1.0+: device type (stored frozen; replay reads the stored value). Absent on v1.0.0 rows. */
  device_type?: DeviceType;
  /** v1.1.0+: the dwell threshold the drum layer waits for, in seconds. */
  dwell_threshold_sec?: number;
  /** v1.1.0+: time on the page before posting, in seconds. */
  dwell_sec?: number;
}

/** Columns the public API reads (note: never `visitor_hash`). */
export const MOMENT_PUBLIC_COLUMNS =
  'id, seq, seed, palette_hash, raw_inputs, generator_version, flags, snapshot_path, thumbnail_path, city, local_time, tz, created_at';

export const MOMENT_YOUR_COLUMNS = 'id, seq, city, local_time, flags, snapshot_path, thumbnail_path, created_at';

export interface MomentRow {
  id: string;
  seq: number | string;
  seed: string;
  palette_hash: string;
  raw_inputs: RawInputs;
  generator_version: string;
  flags: RareFlags;
  snapshot_path: string;
  thumbnail_path: string;
  city: string;
  local_time: string;
  tz: string;
  created_at: string;
  hidden?: boolean;
}

export interface PublicMoment {
  id: string;
  seq: number;
  stamp: string;
  seed: string;
  palette_hash: string;
  raw_inputs: RawInputs;
  generator_version: string;
  flags: RareFlags;
  snapshot_url: string;
  thumbnail_url: string;
  city: string;
  local_time: string;
  tz: string;
  created_at: string;
}

export interface YourMoment {
  id: string;
  seq: number;
  stamp: string;
  thumbnail_url: string;
  snapshot_url: string;
  city: string;
  local_time: string;
  flags: RareFlags;
  created_at: string;
}

const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter'];
const MAX_INTERVALS = 140;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toFinite(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Single-line text field: control chars to spaces, whitespace collapsed, code-point capped. */
function singleLine(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...cleaned].slice(0, maxChars).join('');
}

function sanitizeRhythm(value: unknown): Rhythm {
  const source = asRecord(value);
  const rawIntervals = Array.isArray(source.key_intervals_ms) ? source.key_intervals_ms : [];
  const intervals = rawIntervals
    .slice(-MAX_INTERVALS)
    .map((v) => round4(clamp(toFinite(v, 0), 0, 600000)));
  return {
    duration_ms: round4(clamp(toFinite(source.duration_ms, 0), 0, 3600000)),
    key_intervals_ms: intervals,
    backspaces: Math.round(clamp(toFinite(source.backspaces, 0), 0, 1000)),
    char_count: Math.round(clamp(toFinite(source.char_count, 0), 0, 1000)),
  };
}

/**
 * Coerce a client-supplied `raw_inputs` blob into the canonical record for `version`: whitelist
 * the fields, bound every number, drop anything unknown, and always re-derive the label from
 * `time_of_day` so the stamp and the seed cannot disagree. `message` must already have passed
 * `validateAndFilterMessage`. Rare flags are filled in later by `applyRareFlags`.
 *
 * Server-controlled values come from the version's creation configuration (`getGenerationConfig`),
 * never from the request: the dwell threshold is the version's own constant, and a client-sent
 * `dwell_threshold_sec` is ignored. `dwell_sec` (how long the visitor stayed before posting) is a
 * real observation and stays client-supplied.
 */
export function sanitizeRawInputs(raw: unknown, message: string, version: string): RawInputs {
  const source = asRecord(raw);
  // Fail fast on an unknown version, before any field is derived.
  getGenerationConfig(version);

  const timeOfDay = round4(wrapHours(toFinite(source.time_of_day, 12)));
  const tzRaw = singleLine(source.tz, 64);
  const tz = isValidTimeZone(tzRaw) ? tzRaw : 'UTC';
  const city = singleLine(source.city, 80) || 'Dania Beach';
  const country = singleLine(source.country, 8).toUpperCase() || (city === 'Dania Beach' ? 'US' : '');
  const seasonRaw = singleLine(source.season, 16).toLowerCase();
  const season = (SEASONS as readonly string[]).includes(seasonRaw) ? (seasonRaw as Season) : 'winter';
  const moonPhaseRaw = toFinite(source.moon_phase, 0.5);
  const moonPhase = round4(((moonPhaseRaw % 1) + 1) % 1);

  const sanitized: RawInputs = {
    time_of_day: timeOfDay,
    local_time_label: formatClockHours(timeOfDay),
    tz,
    temperature_c: round4(clamp(toFinite(source.temperature_c, 18), -90, 60)),
    cloud_cover_pct: round4(clamp(toFinite(source.cloud_cover_pct, 0), 0, 100)),
    rain_mm: round4(clamp(toFinite(source.rain_mm, 0), 0, 200)),
    wind_kph: round4(clamp(toFinite(source.wind_kph, 0), 0, 300)),
    wind_dir_deg: round4(((toFinite(source.wind_dir_deg, 0) % 360) + 360) % 360),
    weather_code: Math.round(clamp(toFinite(source.weather_code, 0), 0, 99)),
    city,
    country,
    lat: round4(clamp(toFinite(source.lat, 26.0523), -90, 90)),
    lon: round4(clamp(toFinite(source.lon, -80.1439), -180, 180)),
    message,
    rhythm: sanitizeRhythm(source.rhythm),
    moon_phase: moonPhase,
    season,
    rare_flags: { full_moon: false, local_midnight: false, first_of_utc_day: false, thunderstorm: false },
    snapshot_t: round4(clamp(toFinite(source.snapshot_t, 0), 0, 86400)),
    // Version inputs: device type (client observation), the dwell threshold (the version's
    // server configuration — a request value is ignored) and dwell_sec (observed time on page).
    ...(versionInputFields(source, version) as Pick<RawInputs, 'device_type' | 'dwell_threshold_sec' | 'dwell_sec'>),
  };

  return sanitized;
}

/**
 * Recompute every rare trait from the sanitized inputs. `full_moon`, `local_midnight` and
 * `thunderstorm` come from the inputs themselves; `first_of_utc_day` is the only server-assigned
 * flag and is written into `raw_inputs.rare_flags` before the record is frozen.
 */
export function applyRareFlags(raw: RawInputs, firstOfUtcDay: boolean): RawInputs {
  const flags = computeRareTraits({
    time_of_day: raw.time_of_day,
    moon_phase: raw.moon_phase,
    weather_code: raw.weather_code,
    rare_flags: { first_of_utc_day: firstOfUtcDay },
  }) as RareFlags;
  return { ...raw, rare_flags: flags };
}

/**
 * Server-side identity for a frozen record, computed by the same generator the browser used.
 * `version` selects the generator: v1.0.0 derives the ten-input seed, v1.1.0 folds the device
 * type into the seed. `buildRecipe` ignores `weather_code`, `rare_flags`, `snapshot_t` and
 * unknown fields, so the seed here equals the one the client showed.
 */
export function deriveMomentIdentity(
  raw: RawInputs,
  version: string,
): {
  seed: string;
  paletteHash: string;
  flags: RareFlags;
} {
  const generator = getGenerator(version) as {
    buildRecipe: (inputs: unknown) => { seed: string; paletteHash: string; rareTraits: RareFlags };
  };
  const recipe = generator.buildRecipe(raw);
  return { seed: recipe.seed, paletteHash: recipe.paletteHash, flags: recipe.rareTraits };
}

/** Public URL for an object key inside the public-read `snapshots` bucket. */
export function publicStorageUrl(path: string): string {
  const base = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const encoded = String(path)
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${base}/storage/v1/object/public/snapshots/${encoded}`;
}

export function toPublicMoment(row: MomentRow): PublicMoment {
  const seq = Number(row.seq);
  return {
    id: row.id,
    seq,
    stamp: formatStamp(seq, row.city, row.local_time),
    seed: row.seed,
    palette_hash: row.palette_hash,
    raw_inputs: row.raw_inputs,
    generator_version: row.generator_version,
    flags: row.flags,
    snapshot_url: publicStorageUrl(row.snapshot_path),
    thumbnail_url: publicStorageUrl(row.thumbnail_path),
    city: row.city,
    local_time: row.local_time,
    tz: row.tz,
    created_at: row.created_at,
  };
}

export function toYourMoment(row: MomentRow): YourMoment {
  const seq = Number(row.seq);
  return {
    id: row.id,
    seq,
    stamp: formatStamp(seq, row.city, row.local_time),
    thumbnail_url: publicStorageUrl(row.thumbnail_path),
    snapshot_url: publicStorageUrl(row.snapshot_path),
    city: row.city,
    local_time: row.local_time,
    flags: row.flags,
    created_at: row.created_at,
  };
}

/** True when an insert lost the race for today's single `first_of_utc_day` slot. */
export function isFirstOfDayConflict(
  error: { code?: string | null; message?: string | null; details?: string | null } | null,
): boolean {
  if (!error) return false;
  if (error.code !== '23505') return false;
  return /first_of_utc_day/i.test(`${error.message ?? ''} ${error.details ?? ''}`);
}
