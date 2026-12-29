// Moment — generator v1.1.0: the v1.0.0 picture plus the vinyl-bar score (sound v2), the
// deterministic lane pick, device type as a stored input, and the dwell drum gate.
//
// v1.0.0 is untouched (gen-v1.js and docs/gen-v1-freeze.sha256): the three posted v1.0.0 moments
// keep their generator, their cathedral score and their pixels. This file wraps the frozen v1
// recipe instead of copying it:
//
//   - every visual field (sky, palette, haze, grain, wind, layout, scale, halo, motif, washes,
//     storm flash) is the v1.0.0 object, unchanged, and `renderFrame` is the v1.0.0 renderer, so
//     the picture is the same for the same inputs;
//   - the palette hash is the v1.0.0 palette hash, because the palette is literally the same
//     object (the replay gate compares it against the stored value);
//   - the seed is new: `v1.1.0` over [the v1.0.0 seed, device type], so device type joins the
//     moment's identity without disturbing v1.0.0's hash;
//   - the sound is the vinyl-bar lane score (sound-v2.js) and the v1.0.0 `audio` block is gone.
//
// Frozen on release: a later fix ships as gen-v1.1.1.js registered in registry.js, never an edit.

import {
  buildRecipe as buildRecipeV1,
  computeMoodSignature,
  computeRareTraits,
  computeRhythmMetrics,
  deriveSeed as deriveSeedV1,
  renderFrame,
} from './gen-v1.js';
import { LANE_WEIGHTS, normalizeDeviceType } from './lanes.js';
import { hashString } from './prng.js';
import { buildSound } from './sound-v2.js';

export const GENERATOR_VERSION = 'v1.1.0';

export { computeMoodSignature, computeRareTraits, computeRhythmMetrics, renderFrame };

const DEVICE_LABELS = Object.freeze({ mobile: 'Mobile', tablet: 'Tablet', desktop: 'Desktop' });

/**
 * The v1.1.0 seed: SHA-256 over [version, v1.0.0 seed, device type]. Keeping the v1.0.0 seed as
 * one element means the ten original inputs are hashed exactly as before and only the version
 * string and the device type are new.
 */
export function deriveSeed(rawInputs) {
  const deviceType = normalizeDeviceType(rawInputs && rawInputs.device_type);
  return hashString(JSON.stringify([GENERATOR_VERSION, deriveSeedV1(rawInputs), deviceType]));
}

/**
 * Rows whose v1.0.0 effect text described the cathedral score ("deeper and slower at night",
 * "how wide and long the chords sound", "how the image and sound pulse"). v1.1.0 replaces those
 * three sentences with what the code now computes; every other row keeps its visual sentence and
 * gains its sound-lane weight.
 */
const EFFECT_TEXT_OVERRIDES = Object.freeze({
  time_of_day: 'Sets the sky colors and brightness. It also adds weight 1.4 to the sound lane pick.',
  message: 'Length and writing style set the size of the glow, and add weight 1.2 to the sound lane pick.',
  rhythm: 'Typing, pauses and corrections shape how the image pulses, and add weight 1.0 to the sound lane pick.',
});

function buildExplanations(baseRows, deviceType) {
  const rows = baseRows.map((row) => {
    if (EFFECT_TEXT_OVERRIDES[row.key]) return { ...row, effectText: EFFECT_TEXT_OVERRIDES[row.key] };
    const weight = LANE_WEIGHTS[row.key];
    if (typeof weight === 'number') {
      return { ...row, effectText: `${row.effectText} It also adds weight ${weight} to the sound lane pick.` };
    }
    return { ...row };
  });
  rows.push({
    key: 'device_type',
    label: 'Device',
    editable: false,
    valueLabel: DEVICE_LABELS[deviceType] || DEVICE_LABELS.desktop,
    effectText: `Mobile, tablet or desktop is stored with the moment and adds weight ${LANE_WEIGHTS.device_type} to the sound lane pick.`,
  });
  return rows;
}

/**
 * The full v1.1.0 recipe: the v1.0.0 picture, a v1.1.0 seed, the vinyl-bar `sound`, the
 * plain-language `soundExplanation`, eleven `explanations` rows (the ten v1 rows plus Device)
 * and no v1.0.0 `audio` block.
 */
export function buildRecipe(rawInputs) {
  const base = buildRecipeV1(rawInputs);
  const deviceType = normalizeDeviceType(rawInputs && rawInputs.device_type);
  const seed = deriveSeed(rawInputs);
  const { sound, soundExplanation } = buildSound(rawInputs, seed, base.stormFlash.phaseOffsetSec);
  const { audio: _cathedralAudio, ...visual } = base;

  return {
    ...visual,
    generatorVersion: GENERATOR_VERSION,
    seed,
    deviceType,
    sound,
    soundExplanation,
    explanations: buildExplanations(base.explanations, deviceType),
  };
}
