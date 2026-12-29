// Fixed raw_inputs fixtures for the determinism suite. Never tweak a fixture to make a test
// pass: the golden hashes in determinism.test.mjs are pinned to these exact records.
//
// Shapes follow the canonical v1.0.0 `raw_inputs` contract (M1c card): all ten inputs, plus the
// record fields (tz, lat/lon, weather_code, rare_flags, snapshot_t) that never enter the seed.

export const FIXTURE_A = {
  // Winter night in Dania Beach, full moon, dry, typed message with a backspace.
  time_of_day: 2.6,
  local_time_label: '2:36 AM',
  tz: 'America/New_York',
  temperature_c: 22.4,
  cloud_cover_pct: 35,
  rain_mm: 0.0,
  wind_kph: 14.2,
  wind_dir_deg: 110,
  weather_code: 2,
  city: 'Dania Beach',
  country: 'US',
  lat: 26.0523,
  lon: -80.1439,
  message: 'quiet ocean breeze tonight',
  rhythm: {
    duration_ms: 4200,
    key_intervals_ms: [140, 180, 95, 420],
    backspaces: 1,
    char_count: 25,
  },
  moon_phase: 0.51,
  season: 'winter',
  rare_flags: {
    full_moon: true,
    local_midnight: false,
    first_of_utc_day: false,
    thunderstorm: false,
  },
  snapshot_t: 4.25,
};

export const FIXTURE_B = {
  // Summer noon in Lisbon, heavy cloud, rain, warm air, no message and no typing recorded.
  time_of_day: 13.0,
  local_time_label: '1:00 PM',
  tz: 'Europe/Lisbon',
  temperature_c: 31.4,
  cloud_cover_pct: 80,
  rain_mm: 6.2,
  wind_kph: 22.5,
  wind_dir_deg: 250,
  weather_code: 63,
  city: 'Lisbon',
  country: 'PT',
  lat: 38.7223,
  lon: -9.1393,
  message: '',
  rhythm: {
    duration_ms: 0,
    key_intervals_ms: [],
    backspaces: 0,
    char_count: 0,
  },
  moon_phase: 0.22,
  season: 'summer',
  rare_flags: {
    full_moon: false,
    local_midnight: false,
    first_of_utc_day: false,
    thunderstorm: false,
  },
  snapshot_t: 0,
};

export const FIXTURE_C = {
  // Local midnight thunderstorm in Melbourne (southern winter), first post of the UTC day,
  // a two-line message with an emoji, and a long typed rhythm with pauses and backspaces.
  time_of_day: 0.004,
  local_time_label: '12:00 AM',
  tz: 'Australia/Melbourne',
  temperature_c: 7.5,
  cloud_cover_pct: 95,
  rain_mm: 3.4,
  wind_kph: 46,
  wind_dir_deg: 315,
  weather_code: 96,
  city: 'Melbourne',
  country: 'AU',
  lat: -37.8136,
  lon: 144.9631,
  message: 'Slow morning, loud rain.\nStay a while 🌧️',
  rhythm: {
    duration_ms: 9800,
    key_intervals_ms: [220, 640, 95, 110, 520, 88, 1300],
    backspaces: 4,
    char_count: 38,
  },
  moon_phase: 0.5,
  season: 'winter',
  rare_flags: {
    full_moon: false,
    local_midnight: false,
    first_of_utc_day: true,
    thunderstorm: false,
  },
  snapshot_t: 7.125,
};

export const FIXTURES = { A: FIXTURE_A, B: FIXTURE_B, C: FIXTURE_C };

/** Shallow copy of a fixture with top-level overrides (nested objects are replaced whole). */
export function withOverrides(fixture, overrides) {
  return { ...fixture, ...overrides };
}
