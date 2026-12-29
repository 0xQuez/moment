// Moment — client-side types. Type-only: nothing here emits runtime code, so importing it can
// never pull a server module into the browser bundle.

import type { PublicMoment, RareFlags, RawInputs, Rhythm, YourMoment } from './moment-record';

export type { PublicMoment, RareFlags, RawInputs, Rhythm, YourMoment };

/** The recipe object `buildRecipe(raw_inputs)` returns (the engine is plain JS, so infer it). */
export type Recipe = ReturnType<typeof import('../engine/gen-v1.1.js').buildRecipe>;

export interface ExplanationRow {
  key: string;
  label: string;
  editable: boolean;
  valueLabel: string;
  effectText: string;
}

/** One input's weight and contribution to the winning sound lane (v1.1.0). */
export interface SoundContribution {
  key: string;
  label: string;
  weight: number;
  value: number;
  score: number;
  share: number;
  /** "weight 1.6 × 0.69 = 1.11 (17% of the winning score)" — the row's printed derivation. */
  detail: string;
  /** The same derivation with the input's label in front. */
  text: string;
}

/** The plain-language sound row on the explanation screen (v1.1.0). Absent on v1.0.0 records. */
export interface SoundExplanation {
  key: 'sound';
  label: string;
  lane: string;
  laneLabel: string;
  valueLabel: string;
  effectText: string;
  hash: string;
  totalScore: number;
  laneIndex: number;
  runnerUp: { lane: string; laneIndex: number; laneLabel: string; totalScore: number };
  contributions: SoundContribution[];
  dwellText: string;
  dwell: { thresholdSec: number; dwellSec: number; drumsOn: boolean; drumsNative: boolean };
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
