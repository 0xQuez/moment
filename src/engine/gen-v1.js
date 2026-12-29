// Moment — generator v1.0.0 (FROZEN after the first posted moment).
//
// PURE: every value comes from the stored `raw_inputs` record. No clock, no host, no network,
// no platform RNG. Same inputs + same generator version -> byte-identical recipe and frames.
//
// A fix ships as a new patch file (gen-v1.0.1.js) registered in registry.js. Never edit the
// numbers below once a moment has been posted with this version.
//
// Implements docs/design-spec.md sections 2 (day/night + temperature), 3 (ten inputs, four rare
// traits, render stack) and 5 (explanation rows), against the frozen tokens in tokens-v1.js.

import { hashString, createPrng } from './prng.js';
import { isFullMoon, isLocalMidnight } from './astro.js';
import { ENGINE_TOKENS } from './tokens-v1.js';

export const GENERATOR_VERSION = 'v1.0.0';

/** Local-clock hours that carry a sky keyframe. */
export const KEYFRAME_HOURS = [5, 6, 7.5, 10, 13, 16, 18, 19, 20, 21];

/** Logical canvas: everything is drawn in this space, then scaled to the real buffer. */
export const LOGICAL_WIDTH = 800;
export const LOGICAL_HEIGHT = 1000;

// ---- design-spec constants (section 3 + section 2) ----
const HAZE_CENTER_Y = 590;
const HAZE_SIGMA_BASE = 55;
const HAZE_SIGMA_SPAN = 110;
const HAZE_PEAK_ALPHA = 0.44;
const HAZE_TINT_MIX = 0.5;

const GRAIN_BASE = 1100;
const GRAIN_SPAN = 4900;
const GRAIN_MAX = Math.round(GRAIN_BASE + GRAIN_SPAN); // 6000
const SPRAY_MAX = 180;
const GRAIN_DIAMETER_MIN = 0.6;
const GRAIN_DIAMETER_SPAN = 1.2;
const GRAIN_ALPHA = 0.12;
const SPRAY_DIAMETER_MIN = 1.2;
const SPRAY_DIAMETER_SPAN = 2.6;
const SPRAY_ALPHA = 0.23;
const SPRAY_Y_BASE = 400;
const SPRAY_Y_SPAN = 600;

const WIND_MAX_PX_PER_SEC = 20;
const WIND_FULL_KPH = 50;
const DRIFT_AMPLITUDE_PX = 36;

const BLOOM_BASE = 52;
const BLOOM_SPAN = 130;
const BLOOM_ASPECT = 0.78;
const BLOOM_ALPHA_STOPS = [0.32, 0.12, 0];
const BLOOM_STOP_FRACTIONS = [0, 0.55, 1];

const HALO_BASE = 42;
const HALO_SPAN = 132;
const HALO_ALPHA_STOPS = [0.4, 0.16, 0];
const HALO_ALPHA_STOPS_FULL = [0.62, 0.26, 0];
const HALO_STOP_FRACTIONS = [0, 0.45, 1];
const FULL_MOON_RING = { radiusFactor: 0.69, strokePx: 2, alphaBase: 0.22, alphaAmp: 0.12, periodSec: 9 };

const MIDNIGHT_WASH = { radiusPx: 390, alphaStops: [0.34, 0.14, 0], stopFractions: [0, 0.48, 1] };
const STORM_FLASH = {
  periodSec: 8,
  flashWindowSec: 0.65,
  center: { x: 400, y: 235 },
  radiusPx: 200,
  peakAlpha: 0.1,
};
const STORM_RUMBLE = { startSec: 0.2, endSec: 2.0, periodSec: 8 };

const BASE_FREQ_HZ = 110;
const CHORD_WIDTH_SEMITONES = [7, 19];
const REVERB_DECAY_SEC = [2.4, 8];
const REVERB_WET = [0.24, 0.43];
const PULSE_RATE_RANGE = [10, 26];
const JITTER_RANGE = [0.4, 2.4];
const PULSE_NO_INTERVALS = 15;
const MAX_INTERVALS = 140;
const PAUSE_THRESHOLD_MS = 400;
const MESSAGE_MAX_CODE_POINTS = 140;

const LAYOUTS = [
  { index: 0, name: 'offset_left', motifAnchor: { x: 298, y: 588 }, moonAnchor: { x: 548, y: 330 }, rotationDeg: -12 },
  { index: 1, name: 'offset_right', motifAnchor: { x: 502, y: 580 }, moonAnchor: { x: 272, y: 326 }, rotationDeg: 12 },
  { index: 2, name: 'centered', motifAnchor: { x: 400, y: 620 }, moonAnchor: { x: 414, y: 290 }, rotationDeg: 0 },
];

const MOON_PHASE_NAMES = [
  'New moon',
  'Waxing crescent',
  'First quarter',
  'Waxing gibbous',
  'Full moon',
  'Waning gibbous',
  'Last quarter',
  'Waning crescent',
];

const COMPASS_NAMES = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

const SEASONS = ['spring', 'summer', 'autumn', 'winter'];

// ---------- small math / colour helpers ----------

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** smooth(u) = C(u)^2 * (3 - 2C(u)), per design-spec section 2. */
function smooth(u) {
  const c = clamp(u, 0, 1);
  return c * c * (3 - 2 * c);
}

function toFinite(value, fallback) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

/** Round to `digits` decimals, mapping -0 to 0, for canonical seed material. */
function canonNum(value, digits = 4) {
  const n = toFinite(value, 0);
  const p = 10 ** digits;
  const r = Math.round(n * p) / p;
  return Object.is(r, -0) ? 0 : r;
}

function hexToRgb(hex) {
  const h = String(hex).replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbToHex(rgb) {
  return `#${rgb
    .map((c) => Math.round(clamp(c, 0, 255)).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

function mixRgb(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** `rgba(r, g, b, a)` from a hex string, for canvas fill styles. */
function withAlpha(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.round(clamp(alpha, 0, 1) * 10000) / 10000;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

// ---------- keyframes, temperature, sky ----------

const CANVAS_TOKENS = ENGINE_TOKENS.canvas;
const TEMP_TOKENS = ENGINE_TOKENS.temperature;
const RARE_TOKENS = ENGINE_TOKENS.rareTraits;

const KEYFRAMES = ENGINE_TOKENS.keyframes.map((k) => ({
  hour: k.hour,
  brightness: k.brightness,
  skyTop: hexToRgb(k.skyTop),
  skyMid: hexToRgb(k.skyMid),
  skyBottom: hexToRgb(k.skyBottom),
  ambientTint: hexToRgb(k.ambientTint),
  inkColor: hexToRgb(k.inkColor),
}));

const PAPER_BUILD_RGB = hexToRgb(CANVAS_TOKENS.paperBuildColor);
const COOL_TINT_RGB = hexToRgb(TEMP_TOKENS.coolTint);
const WARM_TINT_RGB = hexToRgb(TEMP_TOKENS.warmTint);

if (KEYFRAMES.length !== KEYFRAME_HOURS.length || KEYFRAMES.some((k, i) => k.hour !== KEYFRAME_HOURS[i])) {
  throw new Error('gen-v1: tokens keyframes do not match KEYFRAME_HOURS');
}

/** Blend the six keyframe fields for a local hour (wraps through midnight). */
function interpolateKeyframes(timeOfDayHours) {
  const h = ((timeOfDayHours % 24) + 24) % 24;
  const hh = h < KEYFRAMES[0].hour ? h + 24 : h;
  const last = KEYFRAMES[KEYFRAMES.length - 1];

  let iA;
  let iB;
  let hA;
  let hB;
  if (hh >= last.hour) {
    iA = KEYFRAMES.length - 1;
    hA = last.hour;
    iB = 0;
    hB = KEYFRAMES[0].hour + 24;
  } else {
    iA = 0;
    for (let i = 0; i < KEYFRAMES.length; i++) {
      if (KEYFRAMES[i].hour <= hh) iA = i;
    }
    iB = iA + 1;
    hA = KEYFRAMES[iA].hour;
    hB = KEYFRAMES[iB].hour;
  }

  const t = smooth((hh - hA) / (hB - hA));
  const a = KEYFRAMES[iA];
  const b = KEYFRAMES[iB];

  return {
    brightness: lerp(a.brightness, b.brightness, t),
    skyTop: mixRgb(a.skyTop, b.skyTop, t),
    skyMid: mixRgb(a.skyMid, b.skyMid, t),
    skyBottom: mixRgb(a.skyBottom, b.skyBottom, t),
    ambientTint: mixRgb(a.ambientTint, b.ambientTint, t),
    inkColor: mixRgb(a.inkColor, b.inkColor, t),
  };
}

/** Temperature offset: -1 (fully cool, at or below minC) .. +1 (fully warm, at or above maxC). */
function temperatureDelta(temperatureC) {
  const t = toFinite(temperatureC, TEMP_TOKENS.fallbackC);
  const span = t < TEMP_TOKENS.neutralC ? TEMP_TOKENS.neutralC - TEMP_TOKENS.minC : TEMP_TOKENS.maxC - TEMP_TOKENS.neutralC;
  return clamp((t - TEMP_TOKENS.neutralC) / span, -1, 1);
}

function shiftTowardTint(rgb, delta, strength) {
  if (delta === 0 || strength === 0) return rgb;
  const tint = delta < 0 ? COOL_TINT_RGB : WARM_TINT_RGB;
  return mixRgb(rgb, tint, Math.abs(delta) * TEMP_TOKENS.maxMix * strength);
}

/** Design-spec section 2: keyframes -> temperature shift -> sky stops + palette. */
function buildSky(timeOfDayHours, temperatureC) {
  const kf = interpolateKeyframes(timeOfDayHours);
  const d = temperatureDelta(temperatureC);
  const strengths = TEMP_TOKENS.targetStrength;

  const shifted = {
    skyTop: shiftTowardTint(kf.skyTop, d, strengths.skyTop),
    skyMid: shiftTowardTint(kf.skyMid, d, strengths.skyMid),
    skyBottom: shiftTowardTint(kf.skyBottom, d, strengths.skyBottom),
    ambientTint: shiftTowardTint(kf.ambientTint, d, strengths.ambientTint),
    inkColor: shiftTowardTint(kf.inkColor, d, strengths.inkColor),
  };

  // Gradient stops: mix each shifted stop 14% toward the shifted ambient tint, then build it up
  // from the paper colour by lerp(0.80, 1, brightness).
  const build = lerp(0.8, 1, kf.brightness);
  const tintMix = CANVAS_TOKENS.ambientTintOpacity;
  const stopRgb = [shifted.skyTop, shifted.skyMid, shifted.skyBottom].map((c) =>
    mixRgb(PAPER_BUILD_RGB, mixRgb(c, shifted.ambientTint, tintMix), build),
  );

  const palette = {
    skyTop: rgbToHex(shifted.skyTop),
    skyMid: rgbToHex(shifted.skyMid),
    skyBottom: rgbToHex(shifted.skyBottom),
    ambientTint: rgbToHex(shifted.ambientTint),
    inkColor: rgbToHex(shifted.inkColor),
  };

  const sky = {
    brightness: canonNum(kf.brightness, 4),
    stops: [
      { pos: 0, color: rgbToHex(stopRgb[0]) },
      { pos: CANVAS_TOKENS.skyMidStop, color: rgbToHex(stopRgb[1]) },
      { pos: 1, color: rgbToHex(stopRgb[2]) },
    ],
    ambientTintRaw: rgbToHex(kf.ambientTint),
    paperBuildColor: CANVAS_TOKENS.paperBuildColor,
  };

  return { sky, palette, temperatureDelta: d, shifted };
}

// ---------- season motif geometry ----------

function fmtCoord(n, digits = 3) {
  const p = 10 ** digits;
  const r = Math.round(n * p) / p;
  return String(Object.is(r, -0) ? 0 : r);
}

/** Circular path through four cubic segments (kappa 0.5522847498). */
function circlePathD(radius) {
  const r = fmtCoord(radius, 3);
  const k = fmtCoord(radius * 0.5522847498307936, 3);
  const nr = fmtCoord(-radius, 3);
  const nk = fmtCoord(-radius * 0.5522847498307936, 3);
  return [
    `M${r} 0`,
    `C${r} ${k} ${k} ${r} 0 ${r}`,
    `C${nk} ${r} ${nr} ${k} ${nr} 0`,
    `C${nr} ${nk} ${nk} ${nr} 0 ${nr}`,
    `C${k} ${nr} ${r} ${nk} ${r} 0`,
    'Z',
  ].join(' ');
}

/** Eight rays from radius `from` to radius `to` at angles k*pi/4. */
function sunRaysPathD(from, to) {
  const parts = [];
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    parts.push(
      `M${fmtCoord(from * Math.cos(a))} ${fmtCoord(from * Math.sin(a))} L${fmtCoord(to * Math.cos(a))} ${fmtCoord(to * Math.sin(a))}`,
    );
  }
  return parts.join(' ');
}

const SEASON_GEOMETRY = Object.freeze({
  spring: {
    motifName: 'open petal',
    primary: ['M0 -139 C-100 -108 -146 -17 -70 47 Q0 83 63 31 C128 -22 103 -106 0 -139 Z'],
    secondary: ['M0 -113 Q-29 -27 4 25 Q32 73 18 143', 'M-9 -29 Q-41 -45 -68 -44'],
  },
  summer: {
    motifName: 'sun disc',
    primary: [circlePathD(115)],
    secondary: [circlePathD(91), sunRaysPathD(128, 149)],
  },
  autumn: {
    motifName: 'folded leaf',
    primary: ['M-116 56 Q-88 -122 121 -105 Q87 78 -116 56 Z'],
    secondary: ['M-135 97 L96 -80', 'M-55 36 L-69 -20 M-8 0 L-26 -51 M36 -35 L69 -27'],
  },
  winter: {
    motifName: 'crystalline lozenges',
    primary: ['M0 -146 L51 0 L0 146 L-51 0 Z', 'M-70 -82 L-41 0 L-70 82 L-99 0 Z', 'M70 -82 L41 0 L70 82 L99 0 Z'],
    secondary: ['M0 -104 L0 104 M-51 0 L51 0'],
  },
});

const PATH_TOKEN = /[MLQCZ]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g;
const PATH_CACHE = new Map();

function parsePath(d) {
  const tokens = String(d).match(PATH_TOKEN);
  if (!tokens) throw new Error(`parsePath: empty path "${d}"`);
  const segs = [];
  let cmd = null;
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[MLQCZ]$/.test(tokens[i])) {
      cmd = tokens[i];
      i++;
      if (cmd === 'M') {
        segs.push({ op: 'M', x: num(), y: num() });
        cmd = 'L';
        continue;
      }
    }
    switch (cmd) {
      case 'L':
        segs.push({ op: 'L', x: num(), y: num() });
        break;
      case 'Q':
        segs.push({ op: 'Q', cx: num(), cy: num(), x: num(), y: num() });
        break;
      case 'C':
        segs.push({ op: 'C', c1x: num(), c1y: num(), c2x: num(), c2y: num(), x: num(), y: num() });
        break;
      case 'Z':
        segs.push({ op: 'Z' });
        cmd = null;
        break;
      default:
        throw new Error(`parsePath: unexpected token "${tokens[i]}" in "${d}"`);
    }
  }
  return segs;
}

function parsedPath(d) {
  let segs = PATH_CACHE.get(d);
  if (!segs) {
    segs = parsePath(d);
    if (PATH_CACHE.size > 256) PATH_CACHE.clear();
    PATH_CACHE.set(d, segs);
  }
  return segs;
}

// ---------- input normalisation ----------

function normalizeText(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

function normalizeSeason(season) {
  const s = typeof season === 'string' ? season.trim().toLowerCase() : '';
  return SEASONS.includes(s) ? s : 'winter';
}

function normalizePhase(phase) {
  return ((toFinite(phase, 0.5) % 1) + 1) % 1;
}

/** `cityKey` = [city, country]: NFC, trimmed, city lowercased, country uppercased. */
function normalizeCityKey(city, country) {
  const c = typeof city === 'string' ? city.normalize('NFC').trim().toLowerCase() : '';
  const k = typeof country === 'string' ? country.normalize('NFC').trim().toUpperCase() : '';
  if (!c) return ['dania beach', 'US'];
  return [c, k];
}

/** Single read of every engine input, with defaults applied once. */
function normalizeInputs(rawInputs) {
  const input = rawInputs && typeof rawInputs === 'object' ? rawInputs : {};
  const rare = input.rare_flags && typeof input.rare_flags === 'object' ? input.rare_flags : {};
  return {
    timeOfDay: ((toFinite(input.time_of_day, 12) % 24) + 24) % 24,
    localTimeLabel: typeof input.local_time_label === 'string' ? input.local_time_label.trim() : '',
    temperatureC: toFinite(input.temperature_c, TEMP_TOKENS.fallbackC),
    cloudCoverPct: clamp(toFinite(input.cloud_cover_pct, 0), 0, 100),
    rainMm: Math.max(0, toFinite(input.rain_mm, 0)),
    windKph: Math.max(0, toFinite(input.wind_kph, 0)),
    windDirDeg: ((toFinite(input.wind_dir_deg, 0) % 360) + 360) % 360,
    weatherCode: toFinite(input.weather_code, 0),
    city: typeof input.city === 'string' ? input.city.trim() : '',
    country: typeof input.country === 'string' ? input.country.trim() : '',
    message: normalizeText(input.message),
    rhythm: input.rhythm && typeof input.rhythm === 'object' ? input.rhythm : null,
    moonPhase: normalizePhase(input.moon_phase),
    season: normalizeSeason(input.season),
    firstOfUtcDay: rare.first_of_utc_day === true,
  };
}

// ---------- ten-input computations ----------

/**
 * Message mood signature. Six numeric signals (never labels) plus the single `scale` value
 * (0..1) that drives bloom size and score size. Throws nothing, handles any string.
 */
export function computeMoodSignature(message) {
  const text = normalizeText(message);
  const codePoints = [...text];
  const length = codePoints.length;

  const lowered = text.normalize('NFC').toLowerCase();
  const loweredNonSpace = [...lowered].filter((c) => !/\s/u.test(c));
  const distinct = new Set(loweredNonSpace);
  const charVariety = distinct.size / Math.max(1, loweredNonSpace.length);

  const punctuationCount = (text.match(/\p{P}/gu) || []).length;
  const upper = (text.match(/\p{Lu}/gu) || []).length;
  const lower = (text.match(/\p{Ll}/gu) || []).length;
  const capsRatio = upper + lower === 0 ? 0 : upper / (upper + lower);
  const emojiCount = (text.match(/\p{Extended_Pictographic}/gu) || []).length;
  const lineBreaks = (text.match(/\n/g) || []).length;

  const raw =
    0.58 * Math.sqrt(clamp(length / MESSAGE_MAX_CODE_POINTS, 0, 1)) +
    0.16 * charVariety +
    0.08 * clamp(punctuationCount / 8, 0, 1) +
    0.06 * capsRatio +
    0.08 * clamp(emojiCount / 4, 0, 1) +
    0.04 * clamp(lineBreaks / 3, 0, 1);

  const scale = length === 0 ? 0 : clamp(raw, 0, 1);

  return {
    length,
    charVariety: canonNum(charVariety, 6),
    punctuationCount,
    capsRatio: canonNum(capsRatio, 6),
    emojiCount,
    lineBreaks,
    scale: canonNum(scale, 6),
  };
}

/**
 * Typing-rhythm metrics. Uses duration_ms, the last 140 key intervals, backspaces and
 * char_count. With no intervals the pulse is a steady 15 BPM and jitter is 0.
 */
export function computeRhythmMetrics(rhythm) {
  const r = rhythm && typeof rhythm === 'object' ? rhythm : {};
  const durationMs = Math.max(0, toFinite(r.duration_ms, 0));
  const rawIntervals = Array.isArray(r.key_intervals_ms) ? r.key_intervals_ms : [];
  const intervals = rawIntervals.slice(-MAX_INTERVALS).map((v) => Math.max(0, toFinite(v, 0)));
  const backspaces = Math.max(0, toFinite(r.backspaces, 0));
  const charCount = Math.max(0, toFinite(r.char_count, 0));

  const wpm = clamp((12000 * charCount) / Math.max(1000, durationMs), 0, 160);

  const pauses = intervals.filter((ms) => ms >= PAUSE_THRESHOLD_MS);
  const meanPauseMs = pauses.length === 0 ? 0 : pauses.reduce((a, b) => a + b, 0) / pauses.length;
  const maxPauseMs = pauses.length === 0 ? 0 : Math.max(...pauses);

  const backspaceRatio = clamp(backspaces / Math.max(1, charCount + backspaces), 0, 1);
  const hasIntervals = intervals.length > 0;

  let pulseRate = PULSE_NO_INTERVALS;
  let jitter = 0;
  if (hasIntervals) {
    const speed =
      clamp(wpm / 100, 0, 1) * (1 - 0.35 * clamp(meanPauseMs / 1200, 0, 1)) * (1 - 0.18 * backspaceRatio);
    pulseRate = lerp(PULSE_RATE_RANGE[0], PULSE_RATE_RANGE[1], speed);
    jitter = lerp(JITTER_RANGE[0], JITTER_RANGE[1], clamp((pulseRate - PULSE_RATE_RANGE[0]) / 16, 0, 1));
  }

  return {
    wpm: canonNum(wpm, 4),
    meanPauseMs: canonNum(meanPauseMs, 4),
    maxPauseMs: canonNum(maxPauseMs, 4),
    backspaceRatio: canonNum(backspaceRatio, 6),
    pulseRate: canonNum(pulseRate, 4),
    jitter: canonNum(jitter, 4),
    hasIntervals,
    intervalCount: intervals.length,
  };
}

/**
 * Rare traits. `full_moon`, `local_midnight` and `thunderstorm` are derived from the stored
 * inputs; `first_of_utc_day` is assigned once by the server at post time and is only read back.
 */
export function computeRareTraits(rawInputs) {
  const n = normalizeInputs(rawInputs);
  return {
    full_moon: isFullMoon(n.moonPhase),
    local_midnight: isLocalMidnight(n.timeOfDay),
    first_of_utc_day: n.firstOfUtcDay,
    thunderstorm: n.weatherCode >= 95 && n.weatherCode <= 99,
  };
}

// ---------- seed identity ----------

function canonicalRhythm(rhythm) {
  const r = rhythm && typeof rhythm === 'object' ? rhythm : {};
  const intervals = Array.isArray(r.key_intervals_ms)
    ? r.key_intervals_ms.slice(-MAX_INTERVALS).map((v) => canonNum(v, 2))
    : [];
  return [canonNum(r.duration_ms, 2), intervals, canonNum(r.backspaces, 2), canonNum(r.char_count, 2)];
}

/**
 * Canonical seed: SHA-256 hex over the ten stored inputs plus GENERATOR_VERSION.
 * Unknown fields (device, screen, viewport, anything a caller adds) and `snapshot_t` are ignored
 * on purpose: the frame you capture is not part of the moment's identity.
 */
export function deriveSeed(rawInputs) {
  const n = normalizeInputs(rawInputs);
  const canonical = [
    GENERATOR_VERSION,
    canonNum(n.timeOfDay, 4),
    canonNum(n.temperatureC, 4),
    canonNum(n.cloudCoverPct, 4),
    canonNum(n.rainMm, 4),
    canonNum(n.windKph, 4),
    canonNum(n.windDirDeg, 4),
    normalizeCityKey(n.city, n.country),
    n.message,
    canonicalRhythm(n.rhythm),
    canonNum(n.moonPhase, 4),
    n.season,
  ];
  return hashString(JSON.stringify(canonical));
}

/** Named sub-stream keyed to the compact [version, cityKey, name] tuple (design-spec §3). */
function cityStream(city, country, name) {
  return createPrng(hashString(JSON.stringify([GENERATOR_VERSION, normalizeCityKey(city, country), name])));
}

/** Named sub-stream keyed to the full seed, so one input never rerolls another's stream. */
function seedStream(seed, name) {
  return createPrng(hashString(JSON.stringify([GENERATOR_VERSION, seed, name])));
}

// ---------- formatting for the explanation rows ----------

function oneDecimal(n) {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function formatClock(hours) {
  const totalMinutes = Math.round(hours * 60);
  const h24 = Math.floor(totalMinutes / 60) % 24;
  const minutes = totalMinutes % 60;
  const suffix = h24 < 12 ? 'AM' : 'PM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

function compassName(deg) {
  return COMPASS_NAMES[Math.round(deg / 45) % 8];
}

function moonPhaseName(phase) {
  return MOON_PHASE_NAMES[Math.floor(phase * 8 + 0.5) % 8];
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function cityLabel(city, country) {
  if (city && country) return `${city}, ${country}`;
  if (city) return city;
  if (country) return country;
  return 'Unknown city';
}

// ---------- recipe ----------

/**
 * Build the full deterministic recipe for a stored `raw_inputs` record.
 * Every visual and audio number the renderer and the score need is resolved here, so
 * `renderFrame` and the audio graph are pure consumers of this object.
 */
export function buildRecipe(rawInputs) {
  const n = normalizeInputs(rawInputs);
  const seed = deriveSeed(rawInputs);

  const { sky, palette, temperatureDelta: delta } = buildSky(n.timeOfDay, n.temperatureC);
  const paletteHash = hashString(JSON.stringify([GENERATOR_VERSION, 'palette', palette]));

  // --- day/night audio factors (design-spec §2) ---
  const night = 1 - smooth((sky.brightness - 0.28) / 0.46);

  // --- haze (cloud cover) ---
  const cloudRatio = clamp(n.cloudCoverPct / 100, 0, 1);
  const hazeRgb = mixRgb(hexToRgb(palette.skyMid), hexToRgb(palette.ambientTint), HAZE_TINT_MIX);
  const haze = {
    enabled: cloudRatio > 0,
    centerY: HAZE_CENTER_Y,
    sigmaPx: canonNum(HAZE_SIGMA_BASE + HAZE_SIGMA_SPAN * cloudRatio, 4),
    peakAlpha: canonNum(HAZE_PEAK_ALPHA * cloudRatio, 6),
    color: rgbToHex(hazeRgb),
    cloudRatio: canonNum(cloudRatio, 6),
  };

  // --- grain and spray (rain) ---
  const rainRatio = clamp(n.rainMm / 8, 0, 1);
  const grain = {
    rainRatio: canonNum(rainRatio, 6),
    count: Math.round(GRAIN_BASE + GRAIN_SPAN * rainRatio),
    sprayCount: Math.round(SPRAY_MAX * rainRatio),
    alpha: GRAIN_ALPHA,
    sprayAlpha: SPRAY_ALPHA,
    grainDiameter: [GRAIN_DIAMETER_MIN, canonNum(GRAIN_DIAMETER_MIN + GRAIN_DIAMETER_SPAN, 4)],
    sprayDiameter: [SPRAY_DIAMETER_MIN, canonNum(SPRAY_DIAMETER_MIN + SPRAY_DIAMETER_SPAN, 4)],
    sprayYBase: SPRAY_Y_BASE,
    sprayYSpan: SPRAY_Y_SPAN,
    inkA: palette.inkColor,
    inkB: sky.ambientTintRaw,
  };

  // --- wind ---
  const theta = (n.windDirDeg * Math.PI) / 180;
  const wind = {
    kph: canonNum(n.windKph, 4),
    dirDeg: canonNum(n.windDirDeg, 4),
    compass: compassName(n.windDirDeg),
    speedPxPerSec: canonNum(lerp(0, WIND_MAX_PX_PER_SEC, clamp(n.windKph / WIND_FULL_KPH, 0, 1)), 6),
    // Meteorological degrees say where the wind comes from; a north wind drifts down (+y).
    dirX: canonNum(-Math.sin(theta), 8),
    dirY: canonNum(Math.cos(theta), 8),
    driftAmplitudePx: DRIFT_AMPLITUDE_PX,
  };

  // --- layout (city stream, first roll) ---
  const layoutRoll = cityStream(n.city, n.country, 'layout').next();
  const layoutSpec = LAYOUTS[Math.min(LAYOUTS.length - 1, Math.floor(LAYOUTS.length * layoutRoll))];
  const layout = {
    index: layoutSpec.index,
    name: layoutSpec.name,
    motifAnchor: { ...layoutSpec.motifAnchor },
    moonAnchor: { ...layoutSpec.moonAnchor },
    rotationDeg: layoutSpec.rotationDeg,
    roll: canonNum(layoutRoll, 8),
  };

  // --- message scale ---
  const mood = computeMoodSignature(n.message);
  const scale = {
    value: mood.scale,
    bloomRadiusX: canonNum(BLOOM_BASE + BLOOM_SPAN * mood.scale, 4),
    bloomRadiusY: canonNum((BLOOM_BASE + BLOOM_SPAN * mood.scale) * BLOOM_ASPECT, 4),
    bloomColor: palette.ambientTint,
    alphaStops: BLOOM_ALPHA_STOPS,
    stopFractions: BLOOM_STOP_FRACTIONS,
    mood,
  };

  // --- typing rhythm pulse ---
  const rhythm = computeRhythmMetrics(n.rhythm);
  const pulse = {
    pulseRate: rhythm.pulseRate,
    jitter: rhythm.jitter,
    hasIntervals: rhythm.hasIntervals,
    intervalCount: rhythm.intervalCount,
    wpm: rhythm.wpm,
    meanPauseMs: rhythm.meanPauseMs,
    maxPauseMs: rhythm.maxPauseMs,
    backspaceRatio: rhythm.backspaceRatio,
  };

  // --- rare traits (computed before the visual blocks that read them) ---
  const rareTraits = computeRareTraits(rawInputs);

  // --- moon halo ---
  const illumination = canonNum((1 - Math.cos(2 * Math.PI * n.moonPhase)) / 2, 6);
  const haloRadius = canonNum(HALO_BASE + HALO_SPAN * illumination, 4);
  const halo = {
    phase: canonNum(n.moonPhase, 6),
    phaseName: moonPhaseName(n.moonPhase),
    illumination,
    radius: haloRadius,
    color: palette.ambientTint,
    alphaStops: rareTraits.full_moon ? HALO_ALPHA_STOPS_FULL : HALO_ALPHA_STOPS,
    stopFractions: HALO_STOP_FRACTIONS,
    ring: {
      enabled: rareTraits.full_moon,
      radiusFactor: FULL_MOON_RING.radiusFactor,
      strokePx: FULL_MOON_RING.strokePx,
      color: RARE_TOKENS.full_moon.accent,
      alphaBase: FULL_MOON_RING.alphaBase,
      alphaAmp: FULL_MOON_RING.alphaAmp,
      periodSec: FULL_MOON_RING.periodSec,
    },
  };

  // --- season motif ---
  const geometry = SEASON_GEOMETRY[n.season];
  const motif = {
    season: n.season,
    seasonName: capitalize(n.season),
    motifName: geometry.motifName,
    primary: geometry.primary.slice(),
    secondary: geometry.secondary.slice(),
    fill: { color: palette.inkColor, alpha: 0.13 },
    underpaint: [
      { color: CANVAS_TOKENS.paperBuildColor, width: 10, alpha: 0.27 },
      { color: CANVAS_TOKENS.motifHighlight, width: 7, alpha: 0.34 },
    ],
    primaryStroke: { color: palette.inkColor, width: 4, alpha: 0.88 },
    secondaryStroke: { color: palette.inkColor, width: 2, alpha: 0.55 },
  };

  // --- rare-trait washes (need the layout moon anchor and the storm stream) ---
  const midnightWash = {
    enabled: rareTraits.local_midnight,
    center: { ...layout.moonAnchor },
    radiusPx: MIDNIGHT_WASH.radiusPx,
    color: RARE_TOKENS.local_midnight.accent,
    alphaStops: MIDNIGHT_WASH.alphaStops,
    stopFractions: MIDNIGHT_WASH.stopFractions,
  };

  const stormRoll = seedStream(seed, 'storm').next();
  const stormFlash = {
    enabled: rareTraits.thunderstorm,
    periodSec: STORM_FLASH.periodSec,
    flashWindowSec: STORM_FLASH.flashWindowSec,
    phaseOffsetSec: canonNum(STORM_FLASH.periodSec * stormRoll, 6),
    center: { ...STORM_FLASH.center },
    radiusPx: STORM_FLASH.radiusPx,
    color: RARE_TOKENS.thunderstorm.accent,
    peakAlpha: STORM_FLASH.peakAlpha,
  };

  // --- audio ---
  const audio = {
    baseFreq: BASE_FREQ_HZ,
    night: canonNum(night, 6),
    nightPitchMultiplier: canonNum(lerp(1, 2 / 3, night), 6),
    // A duration factor, not a BPM factor: 1.30 means the base envelope runs 1.3x slower.
    tempoMultiplier: canonNum(lerp(1, 1.3, night), 6),
    chordWidth: Math.round(lerp(CHORD_WIDTH_SEMITONES[0], CHORD_WIDTH_SEMITONES[1], mood.scale)),
    padLayers: 1 + Math.floor(3 * mood.scale + 1e-9),
    reverbDecaySec: canonNum(lerp(REVERB_DECAY_SEC[0], REVERB_DECAY_SEC[1], mood.scale), 4),
    reverbWet: canonNum(lerp(REVERB_WET[0], REVERB_WET[1], mood.scale), 4),
    pulseBpm: rhythm.pulseRate,
    pulseSwellDb: 1.2,
    rareEffects: {
      full_moon: { enabled: rareTraits.full_moon, shimmer: { semitonesAbove: 19, gainDb: -18 } },
      local_midnight: { enabled: rareTraits.local_midnight, deepFifth: { semitonesBelow: 7, gainDb: -14 } },
      thunderstorm: {
        enabled: rareTraits.thunderstorm,
        rumble: { ...STORM_RUMBLE, phaseOffsetSec: stormFlash.phaseOffsetSec },
      },
      first_of_utc_day: { enabled: rareTraits.first_of_utc_day, audio: 'none' },
    },
  };

  // --- temperature shift summary ---
  const temperatureShift = {
    inputC: canonNum(n.temperatureC, 4),
    delta: canonNum(delta, 4),
    direction: delta < 0 ? 'cool' : delta > 0 ? 'warm' : 'neutral',
    tint: delta < 0 ? TEMP_TOKENS.coolTint : delta > 0 ? TEMP_TOKENS.warmTint : null,
    maxMix: TEMP_TOKENS.maxMix,
    appliedMix: canonNum(Math.abs(delta) * TEMP_TOKENS.maxMix, 6),
  };

  // --- explanation rows (canonical order, one per input) ---
  const windDirWord = compassName(n.windDirDeg);
  const windValueLabel = n.windKph === 0 ? 'Calm' : `${oneDecimal(n.windKph)} km/h from ${windDirWord}`;
  const explanations = [
    {
      key: 'time_of_day',
      label: 'Time of day',
      editable: false,
      valueLabel: `${n.localTimeLabel || formatClock(n.timeOfDay)} local`,
      effectText: 'Sets the sky colors, brightness and base sound. The sound is deeper and slower at night.',
    },
    {
      key: 'temperature_c',
      label: 'Temperature',
      editable: false,
      valueLabel: `${oneDecimal(n.temperatureC)}°C`,
      effectText: 'Colder air cools the colors; warmer air warms them.',
    },
    {
      key: 'cloud_cover_pct',
      label: 'Cloud cover',
      editable: false,
      valueLabel: `${Math.round(n.cloudCoverPct)}%`,
      effectText: 'More cloud makes the haze thicker and softer.',
    },
    {
      key: 'rain_mm',
      label: 'Rain',
      editable: false,
      valueLabel: `${oneDecimal(n.rainMm)} mm`,
      effectText: 'More rain adds grain and fine spray.',
    },
    {
      key: 'wind_kph',
      label: 'Wind',
      editable: false,
      valueLabel: windValueLabel,
      effectText: 'Wind sets how fast and in which direction the light and spray drift.',
    },
    {
      key: 'city',
      label: 'City',
      editable: false,
      valueLabel: cityLabel(n.city, n.country),
      effectText: 'Your city sets the layout and appears on the stamp.',
    },
    {
      key: 'message',
      label: 'Message',
      editable: true,
      valueLabel: n.message || 'No message yet',
      effectText: 'Length and writing style set the size of the glow and how wide and long the chords sound.',
    },
    {
      key: 'rhythm',
      label: 'Typing rhythm',
      editable: true,
      valueLabel: rhythm.hasIntervals ? `${Math.round(rhythm.pulseRate)} beats/min` : 'Steady pulse',
      effectText: 'Typing, pauses and corrections shape how the image and sound pulse.',
    },
    {
      key: 'moon_phase',
      label: 'Moon phase',
      editable: false,
      valueLabel: halo.phaseName,
      effectText: 'A fuller moon makes the halo larger.',
    },
    {
      key: 'season',
      label: 'Season',
      editable: false,
      valueLabel: motif.seasonName,
      effectText: `This season gives the artwork its ${motif.motifName}.`,
    },
  ];

  return {
    generatorVersion: GENERATOR_VERSION,
    seed,
    palette,
    paletteHash,
    sky,
    temperatureShift,
    haze,
    grain,
    wind,
    layout,
    scale,
    pulse,
    halo,
    motif,
    midnightWash,
    stormFlash,
    audio,
    rareTraits,
    explanations,
    mood,
    rhythm,
    message: n.message,
    city: n.city,
    country: n.country,
    season: n.season,
    moonPhase: halo.phase,
    timeOfDay: n.timeOfDay,
    weatherCode: n.weatherCode,
  };
}

// ---------- renderer ----------

const POINT_CACHE = new Map();
const POINT_CACHE_LIMIT = 4;

/** First `max` points of a named seed stream: x, normalised y, size factor, ink selector. */
function samplePoints(seed, name, max) {
  const key = `${seed}|${name}`;
  const hit = POINT_CACHE.get(key);
  if (hit) return hit;
  const rng = seedStream(seed, name);
  const pts = {
    x: new Float64Array(max),
    u: new Float64Array(max),
    size: new Float64Array(max),
    sel: new Float64Array(max),
  };
  for (let i = 0; i < max; i++) {
    pts.x[i] = rng.range(0, LOGICAL_WIDTH);
    pts.u[i] = rng.next();
    pts.size[i] = rng.next();
    pts.sel[i] = rng.next();
  }
  if (POINT_CACHE.size >= POINT_CACHE_LIMIT) POINT_CACHE.clear();
  POINT_CACHE.set(key, pts);
  return pts;
}

/** Common signed wind offset (design-spec §3 input 5): D * 36 * sin(v * t / 36). */
function windDrift(wind, tSeconds) {
  const amp = wind.driftAmplitudePx * Math.sin((wind.speedPxPerSec * tSeconds) / wind.driftAmplitudePx);
  return { x: wind.dirX * amp, y: wind.dirY * amp };
}

function tracePath(ctx, d) {
  const segs = parsedPath(d);
  for (const s of segs) {
    switch (s.op) {
      case 'M':
        ctx.moveTo(s.x, s.y);
        break;
      case 'L':
        ctx.lineTo(s.x, s.y);
        break;
      case 'Q':
        ctx.quadraticCurveTo(s.cx, s.cy, s.x, s.y);
        break;
      case 'C':
        ctx.bezierCurveTo(s.c1x, s.c1y, s.c2x, s.c2y, s.x, s.y);
        break;
      case 'Z':
        ctx.closePath();
        break;
      default:
        break;
    }
  }
}

function paintSky(ctx, sky, width, height) {
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  for (const stop of sky.stops) grad.addColorStop(stop.pos, stop.color);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
}

function paintHaze(ctx, haze, width, height) {
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  for (let y = 0; y <= height; y += 8) {
    const alpha = haze.peakAlpha * Math.exp(-0.5 * ((y - haze.centerY) / haze.sigmaPx) ** 2);
    grad.addColorStop(y / height, withAlpha(haze.color, alpha));
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
}

function paintRadialWash(ctx, wash, center) {
  const r = wash.radiusPx;
  const grad = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, r);
  for (let i = 0; i < wash.stopFractions.length; i++) {
    grad.addColorStop(wash.stopFractions[i], withAlpha(wash.color, wash.alphaStops[i]));
  }
  ctx.fillStyle = grad;
  ctx.fillRect(center.x - r, center.y - r, r * 2, r * 2);
}

function paintHalo(ctx, halo, anchor, drift, tSeconds) {
  const cx = anchor.x + drift.x;
  const cy = anchor.y + drift.y;
  const r = halo.radius;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  for (let i = 0; i < halo.stopFractions.length; i++) {
    grad.addColorStop(halo.stopFractions[i], withAlpha(halo.color, halo.alphaStops[i]));
  }
  ctx.fillStyle = grad;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  if (halo.ring.enabled) {
    const alpha = halo.ring.alphaBase + halo.ring.alphaAmp * Math.sin((2 * Math.PI * tSeconds) / halo.ring.periodSec);
    ctx.beginPath();
    ctx.arc(cx, cy, r * halo.ring.radiusFactor, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(halo.ring.color, alpha);
    ctx.lineWidth = halo.ring.strokePx;
    ctx.stroke();
  }
}

function paintBloom(ctx, scale, anchor, drift, pulse, tSeconds) {
  const phase = (2 * Math.PI * tSeconds * pulse.pulseRate) / 60;
  const factor = 1 + 0.12 * Math.sin(phase);
  const rx = scale.bloomRadiusX;
  const ry = scale.bloomRadiusY;

  ctx.save();
  ctx.translate(anchor.x + drift.x, anchor.y + drift.y);
  ctx.scale(1, ry / rx);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
  for (let i = 0; i < scale.stopFractions.length; i++) {
    grad.addColorStop(scale.stopFractions[i], withAlpha(scale.bloomColor, clamp(scale.alphaStops[i] * factor, 0, 1)));
  }
  ctx.fillStyle = grad;
  ctx.fillRect(-rx, -rx, rx * 2, rx * 2);
  ctx.restore();
}

function paintMotif(ctx, motif, layout, pulse, tSeconds) {
  const phase = (2 * Math.PI * tSeconds * pulse.pulseRate) / 60;
  const jx = pulse.jitter * Math.sin(phase);
  const jy = pulse.jitter * 0.6 * Math.sin(phase + Math.PI / 3);

  ctx.save();
  ctx.translate(layout.motifAnchor.x + jx, layout.motifAnchor.y + jy);
  ctx.rotate((layout.rotationDeg * Math.PI) / 180);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.fillStyle = withAlpha(motif.fill.color, motif.fill.alpha);
  for (const d of motif.primary) {
    ctx.beginPath();
    tracePath(ctx, d);
    ctx.fill();
  }

  for (const under of motif.underpaint) {
    ctx.strokeStyle = withAlpha(under.color, under.alpha);
    ctx.lineWidth = under.width;
    for (const d of motif.primary) {
      ctx.beginPath();
      tracePath(ctx, d);
      ctx.stroke();
    }
  }

  ctx.strokeStyle = withAlpha(motif.primaryStroke.color, motif.primaryStroke.alpha);
  ctx.lineWidth = motif.primaryStroke.width;
  for (const d of motif.primary) {
    ctx.beginPath();
    tracePath(ctx, d);
    ctx.stroke();
  }

  ctx.strokeStyle = withAlpha(motif.secondaryStroke.color, motif.secondaryStroke.alpha);
  ctx.lineWidth = motif.secondaryStroke.width;
  for (const d of motif.secondary) {
    ctx.beginPath();
    tracePath(ctx, d);
    ctx.stroke();
  }

  ctx.restore();
}

function paintSpecks(ctx, points, count, spec) {
  const n = Math.min(count, spec.max);
  for (let group = 0; group < 2; group++) {
    let started = false;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      if ((points.sel[i] < 0.5 ? 0 : 1) !== group) continue;
      let x = points.x[i] + spec.offsetX;
      let y = spec.yBase + spec.ySpan * points.u[i] + spec.offsetY;
      if (spec.wrap) {
        x = ((x % LOGICAL_WIDTH) + LOGICAL_WIDTH) % LOGICAL_WIDTH;
        y = ((y % LOGICAL_HEIGHT) + LOGICAL_HEIGHT) % LOGICAL_HEIGHT;
      }
      const r = (spec.diameterMin + spec.diameterSpan * points.size[i]) / 2;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
      started = true;
    }
    if (started) {
      ctx.fillStyle = withAlpha(group === 0 ? spec.inkA : spec.inkB, spec.alpha);
      ctx.fill();
    }
  }
}

function paintStormFlash(ctx, storm, tSeconds) {
  const q = (((tSeconds + storm.phaseOffsetSec) % storm.periodSec) + storm.periodSec) % storm.periodSec;
  if (!(q >= 0 && q < storm.flashWindowSec)) return;
  const alpha = storm.peakAlpha * Math.sin((Math.PI * q) / storm.flashWindowSec) ** 2;
  const r = storm.radiusPx;
  const cx = storm.center.x;
  const cy = storm.center.y;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  grad.addColorStop(0, withAlpha(storm.color, alpha));
  grad.addColorStop(1, withAlpha(storm.color, 0));
  ctx.fillStyle = grad;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
}

/**
 * Draw one frame of the moment into the p5 instance's canvas.
 *
 * Pure function of (recipe, tSeconds, dims): the same three inputs always paint the same frame.
 * Everything is laid out in the 800x1000 logical space and scaled uniformly to `dims`.
 * It never asks p5 for randomness, noise or time, and it never reads the page or the device.
 *
 * @param p          p5 instance (only `p.drawingContext` is used)
 * @param recipe     the object returned by buildRecipe
 * @param tSeconds   elapsed visual time in seconds
 * @param dims       { width, height } of the backing buffer
 */
export function renderFrame(p, recipe, tSeconds, dims) {
  const ctx = p && p.drawingContext;
  if (!ctx) throw new Error('renderFrame: p5 instance has no drawingContext');

  const width = dims && Number.isFinite(dims.width) && dims.width > 0 ? dims.width : p.width || LOGICAL_WIDTH;
  const height = dims && Number.isFinite(dims.height) && dims.height > 0 ? dims.height : p.height || LOGICAL_HEIGHT;
  const t = Number.isFinite(tSeconds) ? tSeconds : 0;

  const fit = Math.min(width / LOGICAL_WIDTH, height / LOGICAL_HEIGHT);
  const offsetX = (width - LOGICAL_WIDTH * fit) / 2;
  const offsetY = (height - LOGICAL_HEIGHT * fit) / 2;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.translate(offsetX, offsetY);
  ctx.scale(fit, fit);

  // 1. sky
  paintSky(ctx, recipe.sky, LOGICAL_WIDTH, LOGICAL_HEIGHT);

  // 2. cloud haze
  if (recipe.haze.enabled) paintHaze(ctx, recipe.haze, LOGICAL_WIDTH, LOGICAL_HEIGHT);

  // 3. midnight wash
  if (recipe.rareTraits.local_midnight) paintRadialWash(ctx, recipe.midnightWash, recipe.midnightWash.center);

  // everything that drifts shares one signed offset
  const drift = windDrift(recipe.wind, t);

  // 4. moon halo
  paintHalo(ctx, recipe.halo, recipe.layout.moonAnchor, drift, t);

  // 5. message bloom
  paintBloom(ctx, recipe.scale, recipe.layout.motifAnchor, drift, recipe.pulse, t);

  // 6. seasonal figure
  paintMotif(ctx, recipe.motif, recipe.layout, recipe.pulse, t);

  // 7. static grain
  if (recipe.grain.count > 0) {
    paintSpecks(ctx, samplePoints(recipe.seed, 'grain', GRAIN_MAX), recipe.grain.count, {
      max: GRAIN_MAX,
      yBase: 0,
      ySpan: LOGICAL_HEIGHT,
      diameterMin: recipe.grain.grainDiameter[0],
      diameterSpan: recipe.grain.grainDiameter[1] - recipe.grain.grainDiameter[0],
      alpha: recipe.grain.alpha,
      inkA: recipe.grain.inkA,
      inkB: recipe.grain.inkB,
      offsetX: 0,
      offsetY: 0,
      wrap: false,
    });
  }

  // 8. drifting spray
  if (recipe.grain.sprayCount > 0) {
    paintSpecks(ctx, samplePoints(recipe.seed, 'spray', SPRAY_MAX), recipe.grain.sprayCount, {
      max: SPRAY_MAX,
      yBase: recipe.grain.sprayYBase,
      ySpan: recipe.grain.sprayYSpan,
      diameterMin: recipe.grain.sprayDiameter[0],
      diameterSpan: recipe.grain.sprayDiameter[1] - recipe.grain.sprayDiameter[0],
      alpha: recipe.grain.sprayAlpha,
      inkA: recipe.grain.inkA,
      inkB: recipe.grain.inkB,
      offsetX: drift.x,
      offsetY: drift.y,
      wrap: true,
    });
  }

  // 9. localized lightning
  if (recipe.stormFlash.enabled) paintStormFlash(ctx, recipe.stormFlash, t);

  ctx.restore();
}
