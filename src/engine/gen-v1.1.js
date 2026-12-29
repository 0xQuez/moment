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
//   - the visual seed is the v1.0.0 seed: grain and spray sample from it, so device type never
//     changes a pixel. Device type enters a separate `soundSeed` only (PLAN Q12: device returns
//     as a sound-lane input, not a visual one);
//   - the sound is the vinyl-bar lane score (sound-v2.js) and the v1.0.0 `audio` block is gone.
//
// v1.1.0 was never released (no v1.1.0 records exist), so the audio corrections it carries landed
// before the first post. From the first v1.1.0 record on it is frozen like v1.0.0: any later
// recipe change ships as gen-v1.1.1.js registered in registry.js, never an edit here.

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
 * The visual seed of a v1.1.0 record: the v1.0.0 seed, unchanged. Grain and spray read
 * `recipe.seed`, so keeping it device-independent keeps the picture identical to v1.0.0 for the
 * same ten inputs (design-spec §7: no pixel detail may enter the seed).
 */
export function deriveSeed(rawInputs) {
  return deriveSeedV1(rawInputs);
}

/**
 * The v1.1.0 sound seed: SHA-256 over [version, v1.0.0 seed, device type]. Device type joins the
 * score identity only (PLAN Q12 as amended); it never enters the picture.
 */
export function deriveSoundSeed(rawInputs) {
  const deviceType = normalizeDeviceType(rawInputs && rawInputs.device_type);
  return hashString(JSON.stringify([GENERATOR_VERSION, deriveSeedV1(rawInputs), deviceType, 'sound']));
}

/**
 * Rows whose v1.0.0 effect text described the cathedral score ("deeper and slower at night",
 * "how wide and long the chords sound", "how the image and sound pulse"). v1.1.0 replaces those
 * three sentences with what the code now computes; every other row keeps its visual sentence and
 * gains its sound-lane weight.
 */
const EFFECT_TEXT_OVERRIDES = Object.freeze({
  time_of_day:
    'Sets the sky colors and brightness. Night lowers the pitch toward two thirds and slows the tempo, and it adds weight 1.4 to the sound lane pick.',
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
    effectText: `Mobile, tablet or desktop is stored with the moment and adds weight ${LANE_WEIGHTS.device_type} to the sound lane pick. It does not change the picture.`,
  });
  return rows;
}

/**
 * The full v1.1.0 recipe: the v1.0.0 picture and visual seed, a separate device-dependent
 * `soundSeed`, the vinyl-bar `sound`, the plain-language `soundExplanation`, eleven
 * `explanations` rows (the ten v1 rows plus Device) and no v1.0.0 `audio` block.
 */
export function buildRecipe(rawInputs) {
  const base = buildRecipeV1(rawInputs);
  const deviceType = normalizeDeviceType(rawInputs && rawInputs.device_type);
  const soundSeed = deriveSoundSeed(rawInputs);
  const { sound, soundExplanation } = buildSound(
    rawInputs,
    soundSeed,
    base.stormFlash.phaseOffsetSec,
    base.sky.brightness,
  );
  const { audio: _cathedralAudio, ...visual } = base;

  return {
    ...visual,
    generatorVersion: GENERATOR_VERSION,
    soundSeed,
    deviceType,
    sound,
    soundExplanation,
    explanations: buildExplanations(base.explanations, deviceType),
  };
}
