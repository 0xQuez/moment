// Moment — sound v2: turns the selected lane + the stored inputs into every number the vinyl-bar
// score needs (v1.1.0). Pure: same `raw_inputs` + version = the same object, byte for byte.
//
// The groove is built from lane definitions plus a seed stream, never from the message text: the
// message only enters the lane pick (as length + mood signature, the same way every other input
// does). No melody and no lyric is ever generated.
//
// Dwell gate: the drum layer is the only thing time-on-page controls. `dwell_threshold_sec` and
// `dwell_sec` are stored in `raw_inputs`, so a replay rebuilds the same timeline as the visitor
// saw, and the gate never re-seeds the lane or touches a chord.

import { computeRareTraits } from './gen-v1.js';
import {
  LANE_SELECTION_VERSION,
  LANES,
  PROGRESSION_TEMPLATES,
  VOICING_INTERVALS,
  BASS_PATTERN_BY_NAME,
  DRUM_PATTERN_BY_NAME,
  roundLaneNumber,
  selectSoundLane,
} from './lanes.js';
import { createPrng, hashString } from './prng.js';

/** Seconds after reveal start before the drum layer fades in (PLAN "Owner amendments (sound)"). */
export const DEFAULT_DWELL_THRESHOLD_SEC = 20;

const MAX_DWELL_SEC = 86400;
/** Keys the bass root can sit on: F2, G2, A2, Bb2, C3, D3 — low enough to feel warm, never muddy. */
const KEY_MIDIS = Object.freeze([41, 43, 45, 46, 48, 50]);
const PITCH_CLASSES = Object.freeze(['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']);
const CRACKLE_STEPS = 32;

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function finiteOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function smooth(u) {
  const x = clamp(u, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * The day/night lever from design-spec §2: the same brightness that paints the sky also sets the
 * base score's pitch and pace. `pitchMultiplier` scales every pitched frequency; `tempoMultiplier`
 * is a duration factor (a beat lasts longer at night, so BPM divides by it). At hour 13
 * (brightness 1.0) both are 1; at deep night they sit near 2/3 and 1.3×.
 */
export function nightScore(brightness) {
  const b = finiteOr(brightness, 1);
  const night = 1 - smooth((b - 0.28) / 0.46);
  return {
    night: roundLaneNumber(night, 0),
    pitchMultiplier: roundLaneNumber(lerp(1, 2 / 3, night), 1),
    tempoMultiplier: roundLaneNumber(lerp(1, 1.3, night), 1),
  };
}

/**
 * The dwell gate, in one place. `dwell_sec` is time on the page before posting (stored in
 * `raw_inputs`); `dwell_threshold_sec` is the default 20 s, also stored. Drums are native to
 * boom-bap and soft house, so those two lanes play their groove from the start and the gate adds
 * nothing to them — it only turns the other four lanes' drum layer on. It never touches the lane.
 */
export function dwellGate(rawInputs, drumsNative) {
  const input = rawInputs && typeof rawInputs === 'object' ? rawInputs : {};
  const thresholdSec = clamp(
    roundLaneNumber(finiteOr(input.dwell_threshold_sec, DEFAULT_DWELL_THRESHOLD_SEC), DEFAULT_DWELL_THRESHOLD_SEC),
    0,
    3600,
  );
  const dwellSec = clamp(roundLaneNumber(finiteOr(input.dwell_sec, 0), 0), 0, MAX_DWELL_SEC);
  const reached = dwellSec >= thresholdSec;
  return {
    thresholdSec,
    dwellSec,
    reached,
    drumsNative: !!drumsNative,
    drumsOn: !!drumsNative || reached,
  };
}

/** True when a visitor who spent `dwellSec` seconds reached the drum threshold. */
export function isDwellReached(dwellSec, thresholdSec = DEFAULT_DWELL_THRESHOLD_SEC) {
  const threshold = clamp(finiteOr(thresholdSec, DEFAULT_DWELL_THRESHOLD_SEC), 0, 3600);
  const elapsed = Math.max(0, finiteOr(dwellSec, 0));
  return elapsed >= threshold;
}

/** Four bars of bass on the 8th-note grid, each note relative to that bar's chord root. */
function buildBassLine(template, keyMidi, bassStyle) {
  const pattern = BASS_PATTERN_BY_NAME[bassStyle] || [];
  const events = [];
  for (let bar = 0; bar < template.length; bar++) {
    const bassRoot = keyMidi + template[bar].degree;
    for (let step = 0; step < 8; step++) {
      const hit = pattern[step];
      events.push(
        hit
          ? {
              step: bar * 8 + step,
              midi: bassRoot + hit.semitones,
              dur: hit.dur,
              velocity: round2(hit.vel),
            }
          : null,
      );
    }
  }
  return events;
}

/**
 * Build the whole sound recipe for a stored record. `seed` is the sound seed (the v1.1.0 visual
 * seed plus the device type), `stormPhaseOffsetSec` the visual storm phase, so the thunderstorm
 * rumble swells with the flash, and `brightness` the visual sky brightness that sets the night
 * pitch and tempo multipliers.
 */
export function buildSound(rawInputs, seed, stormPhaseOffsetSec, brightness) {
  const version = LANE_SELECTION_VERSION;
  const input = rawInputs && typeof rawInputs === 'object' ? rawInputs : {};
  const selection = selectSoundLane(rawInputs, version);
  const lane = LANES[selection.laneIndex];
  const night = nightScore(brightness);

  const stream = (name) => createPrng(hashString(JSON.stringify([version, seed, 'sound-v2', name])));

  // --- tempo, key, progression ---------------------------------------------------------------
  const tempoRoll = stream('tempo').next();
  // Night stretches the beat (a duration factor, so the BPM divides by it).
  const tempoBpm = round2(lerp(lane.bpm[0], lane.bpm[1], tempoRoll) / night.tempoMultiplier);

  const keyMidi = KEY_MIDIS[Math.floor(stream('key').next() * KEY_MIDIS.length) % KEY_MIDIS.length];
  const template =
    PROGRESSION_TEMPLATES[
      Math.floor(stream('progression').next() * PROGRESSION_TEMPLATES.length) % PROGRESSION_TEMPLATES.length
    ];
  const chords = template.map((slot, bar) => {
    const chordRoot = keyMidi + 12 + slot.degree;
    return {
      bar,
      degree: slot.degree,
      quality: slot.quality,
      name: `${PITCH_CLASSES[((chordRoot % 12) + 12) % 12]}${slot.quality}`,
      midi: VOICING_INTERVALS[slot.quality].map((interval) => chordRoot + interval),
    };
  });

  // --- bass ----------------------------------------------------------------------------------
  const bassEvents = buildBassLine(template, keyMidi, lane.bass);

  // --- drums ---------------------------------------------------------------------------------
  const drumPattern = DRUM_PATTERN_BY_NAME[lane.drums] || DRUM_PATTERN_BY_NAME.brush;
  const drums = {
    pattern: lane.drums,
    native: lane.drumsNative,
    kick: drumPattern.kick.slice(),
    snare: drumPattern.snare.slice(),
    hat: drumPattern.hat.slice(),
  };

  // --- wah / filter motion -------------------------------------------------------------------
  const wahRng = stream('wah');
  const wah = {
    motion: lane.wah.motion,
    baseHz: Math.round(lerp(lane.wah.baseHz[0], lane.wah.baseHz[1], wahRng.next())),
    rateHz: roundLaneNumber(lerp(lane.wah.rateHz[0], lane.wah.rateHz[1], wahRng.next()), lane.wah.rateHz[0]),
    octaves: lane.wah.octaves,
    depth: lane.wah.depth,
    resonance: lane.wah.resonance,
  };

  // --- vinyl: crackle, hiss, wow and flutter -------------------------------------------------
  const vinylRng = stream('vinyl');
  const crackleLevel = roundLaneNumber(lerp(lane.vinyl.crackle[0], lane.vinyl.crackle[1], vinylRng.next()), lane.vinyl.crackle[0]);
  const hissLevel = roundLaneNumber(lerp(lane.vinyl.hiss[0], lane.vinyl.hiss[1], vinylRng.next()), lane.vinyl.hiss[0]);
  const density = roundLaneNumber(lerp(lane.vinyl.density[0], lane.vinyl.density[1], vinylRng.next()), lane.vinyl.density[0]);
  const wowDepth = roundLaneNumber(lerp(lane.vinyl.wowDepth[0], lane.vinyl.wowDepth[1], vinylRng.next()), lane.vinyl.wowDepth[0]);
  const wowRateHz = roundLaneNumber(lerp(lane.vinyl.wowRateHz[0], lane.vinyl.wowRateHz[1], vinylRng.next()), lane.vinyl.wowRateHz[0]);
  const flutterDepth = roundLaneNumber(
    lerp(lane.vinyl.flutterDepth[0], lane.vinyl.flutterDepth[1], vinylRng.next()),
    lane.vinyl.flutterDepth[0],
  );
  const flutterRateHz = roundLaneNumber(
    lerp(lane.vinyl.flutterRateHz[0], lane.vinyl.flutterRateHz[1], vinylRng.next()),
    lane.vinyl.flutterRateHz[0],
  );
  const crackleSteps = [];
  for (let i = 0; i < CRACKLE_STEPS; i++) {
    const gate = vinylRng.next();
    const hit = vinylRng.next();
    crackleSteps.push(gate < density ? round2(0.35 + 0.65 * hit) : 0);
  }
  const vinyl = {
    crackleLevel,
    hissLevel,
    crackleDensity: density,
    crackleSteps,
    wowDepth,
    wowRateHz,
    flutterDepth,
    flutterRateHz,
  };

  // --- room ---------------------------------------------------------------------------------
  const reverbRng = stream('reverb');
  const reverb = {
    decaySec: roundLaneNumber(lerp(lane.reverb.decaySec[0], lane.reverb.decaySec[1], reverbRng.next()), lane.reverb.decaySec[0]),
    wet: lane.reverb.wet,
  };

  // --- dwell + rare accents -------------------------------------------------------------------
  const dwell = dwellGate(rawInputs, lane.drumsNative);
  const rareTraits = computeRareTraits(rawInputs);
  const rareEffects = {
    full_moon: { enabled: rareTraits.full_moon, bell: { semitones: 12, gainDb: -22 } },
    // A quiet deep fifth under the score (design-spec §3): seven semitones down, not an octave.
    local_midnight: { enabled: rareTraits.local_midnight, subBass: { semitones: -7, gainDb: -10 } },
    thunderstorm: {
      enabled: rareTraits.thunderstorm,
      rumble: { startSec: 0.2, endSec: 2.0, periodSec: 8, phaseOffsetSec: roundLaneNumber(finiteOr(stormPhaseOffsetSec, 0), 0) },
    },
    first_of_utc_day: { enabled: rareTraits.first_of_utc_day, audio: 'none' },
  };

  const sound = {
    engine: 'vinyl-bar-v2',
    lane: selection.lane,
    laneIndex: selection.laneIndex,
    laneLabel: selection.laneLabel,
    tempoBpm,
    night,
    swing: lane.swing,
    keyMidi,
    rootNote: `${PITCH_CLASSES[((keyMidi % 12) + 12) % 12]}${Math.floor(keyMidi / 12) - 1}`,
    chordSteps: lane.chordSteps.slice(),
    chords,
    bass: { style: lane.bass, events: bassEvents },
    drums,
    wah,
    vinyl,
    reverb,
    level: lane.level,
    dwell,
    rareEffects,
    selection: {
      version,
      lane: selection.lane,
      laneIndex: selection.laneIndex,
      laneLabel: selection.laneLabel,
      hash: selection.hash,
      totalScore: selection.totalScore,
      runnerUp: selection.runnerUp,
      contributions: selection.contributions,
      scores: selection.scores,
    },
  };

  return { sound, soundExplanation: buildSoundExplanation(sound, selection, dwell) };
}

/** Plain-language sound row: the lane name, every input's weight and contribution, and the dwell rule. */
function buildSoundExplanation(sound, selection, dwell) {
  const lane = LANES[selection.laneIndex];
  const contributions = selection.contributions
    .slice()
    .sort((a, b) => b.score - a.score)
    .map((entry) => ({
      ...entry,
      detail: `weight ${entry.weight}, hashed value ${entry.value.toFixed(2)}, score ${entry.score.toFixed(2)} (${Math.round(entry.share * 100)}% of the winning score)`,
      text: `${entry.label} — weight ${entry.weight}, hashed value ${entry.value.toFixed(2)}, score ${entry.score.toFixed(2)} (${Math.round(entry.share * 100)}% of the winning score)`,
    }));

  let dwellText;
  if (dwell.drumsNative) {
    dwellText = `${lane.label} plays drums from the start. Drums never change which lane is picked.`;
  } else if (dwell.reached) {
    dwellText = `Drums came in ${dwell.thresholdSec} s after the reveal (posted ${Math.round(dwell.dwellSec)} s after the reveal). Drums never change which lane is picked.`;
  } else {
    dwellText = `Drums come in ${dwell.thresholdSec} s after the reveal. Drums never change which lane is picked.`;
  }

  return {
    key: 'sound',
    label: 'Sound',
    lane: selection.lane,
    laneLabel: selection.laneLabel,
    valueLabel: selection.laneLabel,
    effectText:
      `Each of the eleven inputs is hashed with each of the six lane names to give a number from 0 to 1; ` +
      `that number times the input's weight is its score for the lane, and the lane with the highest total wins. ` +
      `${selection.laneLabel} scored ${selection.totalScore.toFixed(2)} against ${selection.runnerUp.laneLabel} at ` +
      `${selection.runnerUp.totalScore.toFixed(2)}. Same inputs and generator version always pick the same lane.` +
      ` Displayed values are rounded separately, so they are not an exact equation.`,
    hash: selection.hash,
    totalScore: selection.totalScore,
    laneIndex: selection.laneIndex,
    runnerUp: selection.runnerUp,
    contributions,
    dwellText,
    dwell: {
      thresholdSec: dwell.thresholdSec,
      dwellSec: dwell.dwellSec,
      drumsOn: dwell.drumsOn,
      drumsNative: dwell.drumsNative,
    },
  };
}
