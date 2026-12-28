// Moment — client-side types. Type-only: nothing here emits runtime code, so importing it can
// never pull a server module into the browser bundle.

import type { PublicMoment, RareFlags, RawInputs, Rhythm, YourMoment } from './moment-record';

export type { PublicMoment, RareFlags, RawInputs, Rhythm, YourMoment };

/** The recipe object `buildRecipe(raw_inputs)` returns (the engine is plain JS, so infer it). */
export type Recipe = ReturnType<typeof import('../engine/gen-v1.js').buildRecipe>;

export interface ExplanationRow {
  key: string;
  label: string;
  editable: boolean;
  valueLabel: string;
  effectText: string;
}

/** `world_inputs` from GET /api/world. */
export interface WorldInputs {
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
  moon_phase: number;
  season: 'spring' | 'summer' | 'autumn' | 'winter';
  rare_flags: RareFlags;
  utc_day: string;
  generated_at: string;
  weather_source: string;
  location_source: string;
}

export interface WorldResponse {
  world_inputs: WorldInputs;
  your_moments: YourMoment[];
}
