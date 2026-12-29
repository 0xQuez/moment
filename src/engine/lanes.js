// Moment — the six vinyl-bar sound lanes and the deterministic, weighted lane pick (v1.1.0).
//
// SPEC "Sound (owner revision 2026-12-29)": the site plays a record from one of six genre lanes,
// and the lane is a deterministic weighted mix of every visitor input. This module is pure: no
// clock, no platform randomness, no network. Every number it returns comes from `raw_inputs`
// plus the generator version string.
//
// How the pick works (this is exactly what the explanation screen tells the visitor):
//   For every input i with a fixed weight w_i, and every lane l, the canonical input value is
//   hashed with the lane id to make r(i, l) in [0, 1). The input's score for that lane is
//   w_i * r(i, l), and the lane's total is the sum over all eleven inputs. The lane with the
//   highest total wins. A single changed input re-rolls only its own r(i, l) terms, so a change
//   of weight w_i can move the winner whenever the gap between the top two lanes is under w_i —
//   which is why every input, device type included, can flip the pick (see tests/sound.test.mjs).
//
// Trade-off: the mix is a weighted deterministic draw, not a hand-tuned "rain means jazz" table.
// That is deliberate — an editorial table cannot promise that "any single input change can change
// the lane", would not be inspectable from one function, and is impossible to explain honestly
// without naming the secret rules. Here the weights are the whole story.

import { computeMoodSignature, computeRhythmMetrics } from './gen-v1.js';
import { hashString } from './prng.js';

export const LANE_SELECTION_VERSION = 'v1.1.0';

/** Lane ids in pick order. The order is part of the hash (a tie can never happen, but it could). */
export const SOUND_LANES = Object.freeze([
  'soul_jazz',
  'jazz_funk',
  'city_pop',
  'mellow_groove',
  'soft_house',
  'boom_bap',
]);

export const DEVICE_TYPES = Object.freeze(['mobile', 'tablet', 'desktop']);

/** Chord qualities the lanes voice: warm extensions only — no bare fifth, no added seventh-less triad. */
export const VOICING_INTERVALS = Object.freeze({
  maj7: [0, 4, 7, 11],
  m9: [0, 3, 7, 10, 14],
  add9: [0, 4, 7, 14],
});

/**
 * Fixed input weights. The sum is the most a lane can score; each contribution is w_i * r in
 * [0, w_i]. City is the heaviest single input and moon phase the lightest, so no input is
 * decorative. Changing any one of these weights changes every lane hash below.
 */
export const LANE_WEIGHTS = Object.freeze({
  time_of_day: 1.4,
  temperature_c: 0.9,
  cloud_cover_pct: 0.8,
  rain_mm: 0.9,
  wind_kph: 0.7,
  city: 1.6,
  message: 1.2,
  rhythm: 1.0,
  moon_phase: 0.6,
  season: 0.7,
  device_type: 0.8,
});

/** Canonical order of the lane inputs — also the order of the explanation list. */
export const LANE_INPUT_KEYS = Object.freeze([
  'time_of_day',
  'temperature_c',
  'cloud_cover_pct',
  'rain_mm',
  'wind_kph',
  'city',
  'message',
  'rhythm',
  'moon_phase',
  'season',
  'device_type',
]);

export const LANE_INPUT_LABELS = Object.freeze({
  time_of_day: 'Time of day',
  temperature_c: 'Temperature',
  cloud_cover_pct: 'Cloud cover',
  rain_mm: 'Rain',
  wind_kph: 'Wind',
  city: 'City',
  message: 'Message',
  rhythm: 'Typing rhythm',
  moon_phase: 'Moon phase',
  season: 'Season',
  device_type: 'Device',
});

/** 8th-note bass patterns: 8 entries per bar, each null (rest) or a note relative to the chord root. */
const BASS_PATTERNS = Object.freeze({
  walk: [
    { semitones: 0, dur: '4n', vel: 0.85 },
    null,
    { semitones: 7, dur: '4n', vel: 0.72 },
    null,
    { semitones: 12, dur: '8n', vel: 0.7 },
    null,
    { semitones: 10, dur: '8n', vel: 0.66 },
    null,
  ],
  syncopated: [
    { semitones: 0, dur: '8n', vel: 0.9 },
    null,
    null,
    { semitones: 0, dur: '8n', vel: 0.68 },
    null,
    { semitones: 7, dur: '8n', vel: 0.78 },
    { semitones: 12, dur: '8n', vel: 0.7 },
    null,
  ],
  octave_pulse: [
    { semitones: 0, dur: '8n', vel: 0.86 },
    { semitones: 12, dur: '8n', vel: 0.64 },
    null,
    { semitones: 0, dur: '8n', vel: 0.74 },
    { semitones: 7, dur: '8n', vel: 0.66 },
    null,
    { semitones: 12, dur: '8n', vel: 0.64 },
    null,
  ],
  long_roots: [
    { semitones: 0, dur: '2n', vel: 0.8 },
    null,
    null,
    null,
    { semitones: 7, dur: '4n', vel: 0.64 },
    null,
    null,
    null,
  ],
  offbeat_pulse: [
    null,
    { semitones: 0, dur: '8n', vel: 0.82 },
    null,
    { semitones: 0, dur: '8n', vel: 0.72 },
    { semitones: 12, dur: '8n', vel: 0.7 },
    null,
    { semitones: 7, dur: '8n', vel: 0.72 },
    null,
  ],
  boom_root_fifth: [
    { semitones: 0, dur: '4n', vel: 0.92 },
    null,
    null,
    { semitones: 0, dur: '8n', vel: 0.68 },
    null,
    { semitones: 7, dur: '8n', vel: 0.8 },
    null,
    { semitones: 12, dur: '8n', vel: 0.62 },
  ],
});

/** 16-step drum patterns (16th-note grid, one bar). 0 = rest, otherwise the hit velocity. */
const DRUM_PATTERNS = Object.freeze({
  brush: {
    kick: [0.9, 0, 0, 0, 0, 0, 0.6, 0, 0.55, 0, 0, 0, 0, 0, 0.5, 0],
    snare: [0, 0, 0, 0, 0.34, 0, 0, 0, 0, 0, 0, 0, 0.36, 0, 0, 0],
    hat: [0.3, 0, 0.22, 0, 0.3, 0, 0.22, 0, 0.3, 0, 0.22, 0, 0.3, 0, 0.22, 0],
  },
  funk_hat: {
    kick: [0.95, 0, 0, 0.6, 0, 0, 0.75, 0, 0.5, 0, 0, 0.55, 0, 0, 0, 0],
    snare: [0, 0, 0, 0, 0.72, 0, 0, 0, 0, 0, 0, 0.5, 0.74, 0, 0, 0.32],
    hat: [0.4, 0.18, 0.3, 0.16, 0.4, 0.18, 0.3, 0.16, 0.4, 0.18, 0.3, 0.16, 0.4, 0.18, 0.3, 0.2],
  },
  city_gate: {
    kick: [0.92, 0, 0, 0, 0, 0, 0, 0, 0.68, 0, 0, 0, 0, 0, 0.5, 0],
    snare: [0, 0, 0, 0, 0.68, 0, 0, 0, 0, 0, 0, 0, 0.7, 0, 0, 0],
    hat: [0.34, 0, 0.26, 0, 0.34, 0, 0.26, 0, 0.34, 0, 0.26, 0, 0.34, 0, 0.28, 0.18],
  },
  soft_kick: {
    kick: [0.82, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.6, 0, 0, 0, 0, 0],
    snare: [0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0, 0, 0, 0.32, 0, 0, 0],
    hat: [0, 0, 0.24, 0, 0, 0, 0.24, 0, 0, 0, 0.24, 0, 0, 0, 0.26, 0],
  },
  four_on_floor: {
    kick: [0.95, 0, 0, 0, 0.9, 0, 0, 0, 0.95, 0, 0, 0, 0.9, 0, 0, 0],
    snare: [0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0, 0.52, 0, 0, 0],
    hat: [0, 0, 0.42, 0, 0, 0, 0.42, 0, 0, 0, 0.42, 0, 0, 0, 0.44, 0.2],
  },
  boom_bap: {
    kick: [0.98, 0, 0, 0, 0, 0, 0.78, 0, 0, 0, 0.72, 0, 0, 0, 0, 0],
    snare: [0, 0, 0, 0, 0.86, 0, 0, 0, 0, 0, 0, 0, 0.88, 0, 0, 0.28],
    hat: [0.42, 0, 0.3, 0.2, 0.42, 0, 0.3, 0.2, 0.42, 0, 0.3, 0.2, 0.42, 0, 0.32, 0.22],
  },
});

/**
 * Chord progression templates (four bars). Each entry is a diatonic scale degree above the key
 * root plus one of the three voiced qualities — every chord is in tune with its key, none is a
 * bare fifth.
 */
const PROGRESSIONS = Object.freeze([
  [
    { degree: 5, quality: 'add9' },
    { degree: 2, quality: 'm9' },
    { degree: 0, quality: 'maj7' },
    { degree: 9, quality: 'm9' },
  ],
  [
    { degree: 0, quality: 'maj7' },
    { degree: 9, quality: 'm9' },
    { degree: 2, quality: 'm9' },
    { degree: 7, quality: 'add9' },
  ],
  [
    { degree: 0, quality: 'add9' },
    { degree: 5, quality: 'maj7' },
    { degree: 2, quality: 'm9' },
    { degree: 9, quality: 'm9' },
  ],
  [
    { degree: 9, quality: 'm9' },
    { degree: 2, quality: 'm9' },
    { degree: 7, quality: 'add9' },
    { degree: 0, quality: 'maj7' },
  ],
]);

/**
 * The six lanes. `bpm`, `wah`, `vinyl`, `reverb` ranges are sampled once from the seed stream;
 * `swing`, `bass`, `drums`, `chordSteps` are fixed per lane so a lane is recognisable by ear.
 * `drumsNative: true` (boom-bap, soft house) means the lane's groove plays drums from the start;
 * the other four lanes bring their drums in once the dwell threshold is reached (PLAN "Owner
 * amendments (sound)"). Drums never change the lane.
 */
export const LANES = Object.freeze([
  {
    id: 'soul_jazz',
    label: 'Soul jazz',
    index: 0,
    bpm: [86, 100],
    swing: 0.16,
    chordSteps: [1, 0, 0, 1, 0, 0, 1, 0],
    bass: 'walk',
    drums: 'brush',
    drumsNative: false,
    wah: { motion: 'sweep', baseHz: [620, 980], rateHz: [0.05, 0.12], octaves: 1.3, depth: 0.5, resonance: 0.9 },
    vinyl: { crackle: [0.05, 0.11], hiss: [0.015, 0.035], density: [0.22, 0.38], wowDepth: [0.06, 0.09], wowRateHz: [0.42, 0.62], flutterDepth: [0.012, 0.022], flutterRateHz: [5.6, 7.2] },
    reverb: { decaySec: [1.5, 2.1], wet: 0.2 },
    level: 0.62,
  },
  {
    id: 'jazz_funk',
    label: 'Jazz funk',
    index: 1,
    bpm: [100, 116],
    swing: 0.12,
    chordSteps: [1, 0, 1, 0, 0, 1, 0, 0],
    bass: 'syncopated',
    drums: 'funk_hat',
    drumsNative: false,
    wah: { motion: 'wah', baseHz: [700, 1120], rateHz: [0.18, 0.4], octaves: 1.5, depth: 0.72, resonance: 1.3 },
    vinyl: { crackle: [0.06, 0.12], hiss: [0.014, 0.03], density: [0.24, 0.42], wowDepth: [0.05, 0.08], wowRateHz: [0.5, 0.7], flutterDepth: [0.014, 0.024], flutterRateHz: [6.2, 7.8] },
    reverb: { decaySec: [1.2, 1.7], wet: 0.16 },
    level: 0.6,
  },
  {
    id: 'city_pop',
    label: 'City pop',
    index: 2,
    bpm: [100, 118],
    swing: 0.08,
    chordSteps: [1, 0, 0, 1, 1, 0, 0, 1],
    bass: 'octave_pulse',
    drums: 'city_gate',
    drumsNative: false,
    wah: { motion: 'sweep', baseHz: [900, 1500], rateHz: [0.09, 0.2], octaves: 1.8, depth: 0.42, resonance: 1.0 },
    vinyl: { crackle: [0.035, 0.08], hiss: [0.01, 0.024], density: [0.16, 0.3], wowDepth: [0.04, 0.07], wowRateHz: [0.46, 0.66], flutterDepth: [0.01, 0.018], flutterRateHz: [5.8, 7.4] },
    reverb: { decaySec: [1.8, 2.4], wet: 0.24 },
    level: 0.64,
  },
  {
    id: 'mellow_groove',
    label: 'Mellow groove',
    index: 3,
    bpm: [80, 96],
    swing: 0.18,
    chordSteps: [1, 0, 0, 0, 0, 0, 1, 0],
    bass: 'long_roots',
    drums: 'soft_kick',
    drumsNative: false,
    wah: { motion: 'sweep', baseHz: [480, 780], rateHz: [0.04, 0.1], octaves: 1.1, depth: 0.46, resonance: 0.8 },
    vinyl: { crackle: [0.07, 0.14], hiss: [0.02, 0.042], density: [0.28, 0.46], wowDepth: [0.07, 0.1], wowRateHz: [0.4, 0.58], flutterDepth: [0.012, 0.02], flutterRateHz: [5.2, 6.8] },
    reverb: { decaySec: [1.9, 2.6], wet: 0.22 },
    level: 0.62,
  },
  {
    id: 'soft_house',
    label: 'Soft house',
    index: 4,
    bpm: [114, 124],
    swing: 0.05,
    chordSteps: [0, 0, 1, 0, 0, 0, 1, 0],
    bass: 'offbeat_pulse',
    drums: 'four_on_floor',
    drumsNative: true,
    wah: { motion: 'sweep', baseHz: [820, 1380], rateHz: [0.11, 0.24], octaves: 1.6, depth: 0.55, resonance: 1.1 },
    vinyl: { crackle: [0.03, 0.07], hiss: [0.01, 0.022], density: [0.14, 0.28], wowDepth: [0.035, 0.06], wowRateHz: [0.5, 0.68], flutterDepth: [0.008, 0.016], flutterRateHz: [6.0, 7.6] },
    reverb: { decaySec: [1.6, 2.2], wet: 0.2 },
    level: 0.6,
  },
  {
    id: 'boom_bap',
    label: 'Boom-bap',
    index: 5,
    bpm: [82, 94],
    swing: 0.22,
    chordSteps: [1, 0, 0, 0, 1, 0, 0, 0],
    bass: 'boom_root_fifth',
    drums: 'boom_bap',
    drumsNative: true,
    wah: { motion: 'wah', baseHz: [520, 860], rateHz: [0.1, 0.22], octaves: 1.2, depth: 0.6, resonance: 1.2 },
    vinyl: { crackle: [0.1, 0.18], hiss: [0.022, 0.045], density: [0.32, 0.5], wowDepth: [0.08, 0.12], wowRateHz: [0.38, 0.56], flutterDepth: [0.016, 0.028], flutterRateHz: [5.4, 7.0] },
    reverb: { decaySec: [1.3, 1.9], wet: 0.17 },
    level: 0.66,
  },
]);

export const BASS_PATTERN_BY_NAME = BASS_PATTERNS;
export const DRUM_PATTERN_BY_NAME = DRUM_PATTERNS;
export const PROGRESSION_TEMPLATES = PROGRESSIONS;

/** Throws-free device normalisation; anything unrecognised is a desktop. */
export function normalizeDeviceType(value) {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return s === 'mobile' || s === 'tablet' ? s : 'desktop';
}

export function laneById(id) {
  return LANES.find((lane) => lane.id === id) || null;
}

function round4(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(n * 10000) / 10000;
}

function clampNumber(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

/**
 * The canonical value of each lane input. Two records with the same canonical values pick the
 * same lane; a record that differs in any one input differs in that one canonical value (that is
 * the property the single-input-flip tests exercise).
 */
export function canonicalLaneInputs(rawInputs) {
  const input = rawInputs && typeof rawInputs === 'object' ? rawInputs : {};
  const timeOfDay = ((round4(input.time_of_day, 12) % 24) + 24) % 24;
  const city = typeof input.city === 'string' ? input.city.normalize('NFC').trim().toLowerCase() : '';
  const country = typeof input.country === 'string' ? input.country.normalize('NFC').trim().toUpperCase() : '';
  const message = typeof input.message === 'string' ? input.message.replace(/\r\n?/g, '\n').trim() : '';
  const mood = computeMoodSignature(message);
  const rhythm = computeRhythmMetrics(input.rhythm);
  const seasonRaw = typeof input.season === 'string' ? input.season.trim().toLowerCase() : '';

  return {
    time_of_day: round4(timeOfDay, 12),
    temperature_c: round4(input.temperature_c, 18),
    cloud_cover_pct: clampNumber(round4(input.cloud_cover_pct, 0), 0, 100),
    rain_mm: Math.max(0, round4(input.rain_mm, 0)),
    // Wind is one input: speed and direction both belong to it.
    wind_kph: [Math.max(0, round4(input.wind_kph, 0)), ((round4(input.wind_dir_deg, 0) % 360) + 360) % 360],
    city: [city || 'dania beach', country],
    // Message enters the mix as its length + mood signature — never as text a model interprets.
    message: [mood.length, mood.scale, mood.charVariety, mood.punctuationCount, mood.capsRatio, mood.emojiCount],
    rhythm: [rhythm.pulseRate, rhythm.jitter, rhythm.wpm, rhythm.meanPauseMs, rhythm.backspaceRatio, rhythm.hasIntervals],
    moon_phase: round4(((round4(input.moon_phase, 0.5) % 1) + 1) % 1, 0.5),
    season: ['spring', 'summer', 'autumn', 'winter'].includes(seasonRaw) ? seasonRaw : 'winter',
    device_type: normalizeDeviceType(input.device_type),
  };
}

/** SHA-256 hex over the version, weights and all eleven canonical inputs — the stable pick hash. */
export function soundLaneHash(rawInputs, version = LANE_SELECTION_VERSION) {
  const canonical = canonicalLaneInputs(rawInputs);
  return hashString(
    JSON.stringify([
      version,
      'sound-lane',
      LANE_WEIGHTS,
      LANE_INPUT_KEYS.map((key) => canonical[key]),
    ]),
  );
}

/** r(i, lane) in [0, 1) from the first 32 bits of a SHA-256 hex digest. */
function laneRoll(version, laneId, inputKey, canonicalValue) {
  const digest = hashString(JSON.stringify([version, 'lane-roll', laneId, inputKey, canonicalValue]));
  return parseInt(digest.slice(0, 8), 16) / 4294967296;
}

/**
 * Pick the lane from the stored inputs.
 *
 * @returns {{
 *   version: string,
 *   lane: string,
 *   laneIndex: number,
 *   laneLabel: string,
 *   hash: string,
 *   totalScore: number,
 *   runnerUp: { lane: string, laneIndex: number, laneLabel: string, totalScore: number },
 *   contributions: Array<{ key: string, label: string, weight: number, value: number, score: number, share: number }>,
 *   scores: Array<{ lane: string, laneIndex: number, laneLabel: string, totalScore: number }>,
 * }}
 */
export function selectSoundLane(rawInputs, version = LANE_SELECTION_VERSION) {
  const canonical = canonicalLaneInputs(rawInputs);
  const matrix = LANES.map((lane) => {
    const perInput = LANE_INPUT_KEYS.map((key) => {
      const weight = LANE_WEIGHTS[key];
      const value = laneRoll(version, lane.id, key, canonical[key]);
      return { key, value, weight, score: weight * value };
    });
    const totalScore = perInput.reduce((sum, entry) => sum + entry.score, 0);
    return { lane, perInput, totalScore };
  });

  let winner = matrix[0];
  for (const entry of matrix) {
    if (entry.totalScore > winner.totalScore) winner = entry;
  }
  const sorted = matrix.slice().sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    return a.lane.index - b.lane.index;
  });
  const runnerUp = sorted[1];
  const totalScore = winner.totalScore || 1;

  return {
    version,
    lane: winner.lane.id,
    laneIndex: winner.lane.index,
    laneLabel: winner.lane.label,
    hash: soundLaneHash(rawInputs, version),
    totalScore: Math.round(winner.totalScore * 10000) / 10000,
    runnerUp: {
      lane: runnerUp.lane.id,
      laneIndex: runnerUp.lane.index,
      laneLabel: runnerUp.lane.label,
      totalScore: Math.round(runnerUp.totalScore * 10000) / 10000,
    },
    contributions: winner.perInput.map((entry) => ({
      key: entry.key,
      label: LANE_INPUT_LABELS[entry.key],
      weight: entry.weight,
      value: Math.round(entry.value * 10000) / 10000,
      score: Math.round(entry.score * 10000) / 10000,
      share: Math.round((entry.score / totalScore) * 10000) / 10000,
    })),
    scores: sorted.map((entry) => ({
      lane: entry.lane.id,
      laneIndex: entry.lane.index,
      laneLabel: entry.lane.label,
      totalScore: Math.round(entry.totalScore * 10000) / 10000,
    })),
  };
}

export { round4 as roundLaneNumber };
