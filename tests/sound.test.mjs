// Moment — sound v2: the six lanes, the deterministic weighted lane pick, the dwell drum gate
// and the audio parameter snapshot (v1.1.0).
//
// Run: npm run test:unit   (node --test tests/*.test.mjs)
//
// What this suite protects:
//   1. the lane roster — six lanes, eleven weighted inputs, maj7/m9/add9 voicings only
//   2. the pick is provable — pinned hash vectors for eight records; same inputs = same lane
//   3. one changed input can change the lane — device-only and city-only flips are pinned, and
//      every one of the eleven inputs is shown to flip the lane somewhere
//   4. the weights actually are the derivation — score = weight x hashed value, shares sum to 1
//   5. the audio parameters are a snapshot — one changed number means a new generator version
//   6. the dwell gate only opens the drum layer — it never changes the lane
//   7. the v1.1.0 recipe is the v1.0.0 picture + the new seed + the new sound (v1.0.0 untouched)

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildRecipe as buildV1 } from '../src/engine/gen-v1.js';
import { buildRecipe, deriveSeed, deriveSoundSeed, GENERATOR_VERSION } from '../src/engine/gen-v1.1.js';
import {
  LANES,
  LANE_INPUT_KEYS,
  LANE_WEIGHTS,
  SOUND_LANES,
  VOICING_INTERVALS,
  canonicalLaneInputs,
  normalizeDeviceType,
  selectSoundLane,
  soundLaneHash,
} from '../src/engine/lanes.js';
import { DEFAULT_DWELL_THRESHOLD_SEC, dwellGate, isDwellReached, nightScore } from '../src/engine/sound-v2.js';
import { FIXTURE_A, FIXTURE_B, FIXTURE_C, withOverrides } from './fixtures.mjs';
import { createVinylBarAudio } from '../src/audio/vinyl-bar.js';
import { createCathedralAudio } from '../src/audio/cathedral.js';
import {
  DIAGNOSTIC_GETTERS,
  DIAGNOSTICS_GLOBAL,
  createAudioDiagnostics,
  publishAudioDiagnostics,
} from '../src/audio/diagnostics.js';
import {
  FIRST_GESTURE_KEY,
  firstGestureBootstrapScript,
  installFirstGesture,
} from '../src/lib/first-gesture.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// ---------- 1. roster ----------

test('lanes: the six lanes and their definitions', () => {
  assert.deepEqual(SOUND_LANES, ['soul_jazz', 'jazz_funk', 'city_pop', 'mellow_groove', 'soft_house', 'boom_bap']);
  assert.equal(LANES.length, 6);
  for (const [i, lane] of LANES.entries()) {
    assert.equal(lane.index, i, `${lane.id} index`);
    assert.equal(lane.id, SOUND_LANES[i]);
    assert.ok(lane.bpm[0] < lane.bpm[1] && lane.bpm[0] >= 70 && lane.bpm[1] <= 130, `${lane.id} bpm range`);
    assert.ok(lane.swing >= 0 && lane.swing <= 0.35, `${lane.id} swing`);
    assert.ok(Array.isArray(lane.chordSteps) && lane.chordSteps.length === 8, `${lane.id} chord grid`);
    assert.ok(lane.chordSteps.some((step) => step === 1), `${lane.id} plays at least one chord per bar`);
    assert.ok(lane.drums && lane.drums.length > 0, `${lane.id} names a drum pattern`);
    assert.ok(lane.wah && lane.wah.baseHz && lane.wah.rateHz, `${lane.id} has filter/wah motion`);
    assert.ok(lane.vinyl && lane.vinyl.crackle && lane.vinyl.wowDepth && lane.vinyl.flutterDepth, `${lane.id} vinyl bed`);
    assert.ok(lane.reverb && lane.reverb.decaySec && lane.reverb.wet > 0, `${lane.id} room`);
  }
  // Drums are native to boom-bap and soft house; the other four wait for the dwell threshold.
  assert.deepEqual(
    LANES.filter((lane) => lane.drumsNative).map((lane) => lane.id),
    ['soft_house', 'boom_bap'],
  );

  // Warm extensions only: every quality has a third (no hollow open fifth) and a colour tone.
  assert.deepEqual(Object.keys(VOICING_INTERVALS).sort(), ['add9', 'm9', 'maj7']);
  for (const [quality, intervals] of Object.entries(VOICING_INTERVALS)) {
    assert.equal(intervals.includes(3) || intervals.includes(4), true, `${quality} has a third`);
    assert.ok(intervals.length >= 4, `${quality} has at least four voices`);
  }
});

test('lanes: eleven weighted inputs, all positive, device included', () => {
  assert.equal(LANE_INPUT_KEYS.length, 11);
  assert.deepEqual(Object.keys(LANE_WEIGHTS).sort(), LANE_INPUT_KEYS.slice().sort());
  assert.ok(LANE_INPUT_KEYS.includes('device_type'));
  for (const key of LANE_INPUT_KEYS) {
    const weight = LANE_WEIGHTS[key];
    assert.ok(Number.isFinite(weight) && weight > 0, `${key} weight`);
  }
  // The weights are the whole story, so their sum is the top of the scale.
  const total = Object.values(LANE_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.equal(Math.round(total * 100) / 100, 10.6);
  assert.equal(Math.round(LANE_WEIGHTS.city * 10), 16, 'city is the heaviest input');
});

// ---------- 2. pinned lane hash vectors ----------

const VECTORS = [
  {
    name: 'A · 7 AM Tokyo desktop',
    raw: { ...FIXTURE_A, time_of_day: 7, city: 'Tokyo', country: 'JP', device_type: 'desktop' },
    lane: 'mellow_groove',
    hash: 'b007ffca45bf2b02f8a383c47a2535d779b27948f4ca42b74ea377e07ccda7cb',
    totalScore: 6.1799,
    runnerUp: 'city_pop',
  },
  {
    name: 'A · 7 AM Tokyo tablet (device-only flip of vector 1)',
    raw: { ...FIXTURE_A, time_of_day: 7, city: 'Tokyo', country: 'JP', device_type: 'tablet' },
    lane: 'soul_jazz',
    hash: '0f1694f3330716290b2a68135bb39f734d0b83f7b9eb337e0ef744b12d16517c',
    totalScore: 5.9794,
    runnerUp: 'mellow_groove',
  },
  {
    name: 'A · 7 AM Tokyo mobile',
    raw: { ...FIXTURE_A, time_of_day: 7, city: 'Tokyo', country: 'JP', device_type: 'mobile' },
    lane: 'mellow_groove',
    hash: 'ad6f521425483f4e0dcc1b0e2b58916cf3de47fcd7ad27f2a7184cfaef522bf5',
    totalScore: 5.8635,
    runnerUp: 'city_pop',
  },
  {
    name: 'B · 7 AM Tokyo desktop',
    raw: { ...FIXTURE_B, time_of_day: 7, city: 'Tokyo', country: 'JP', device_type: 'desktop' },
    lane: 'city_pop',
    hash: '9101ddf28a39f97e07265ad1943c7e74effb32e79a5ef565c0eb4788799c7a3d',
    totalScore: 7.1127,
    runnerUp: 'soul_jazz',
  },
  {
    name: 'B · 7 AM Cape Coral desktop (city-only flip of vector 4)',
    raw: { ...FIXTURE_B, time_of_day: 7, city: 'Cape Coral', country: 'US', device_type: 'desktop' },
    lane: 'soul_jazz',
    hash: '849aaf53f38cb350a6a72be2166bfb108dc81389017a6f0694b7f0002747688d',
    totalScore: 6.4661,
    runnerUp: 'city_pop',
  },
  {
    name: 'A · 6 AM Melbourne mobile',
    raw: { ...FIXTURE_A, time_of_day: 6, city: 'Melbourne', country: 'AU', device_type: 'mobile' },
    lane: 'boom_bap',
    hash: '0e79a7c6f964699d8f1797c01cf83cb0883ad74c03f561809c59b745105b9351',
    totalScore: 6.4509,
    runnerUp: 'mellow_groove',
  },
  {
    name: 'B · 8 AM Osaka mobile',
    raw: { ...FIXTURE_B, time_of_day: 8, city: 'Osaka', country: 'JP', device_type: 'mobile' },
    lane: 'soft_house',
    hash: '14e671a1ab68acb764b617d13164b489ba7055b39f708fb6a887b4f17aef09c7',
    totalScore: 5.9733,
    runnerUp: 'jazz_funk',
  },
  {
    name: 'A · 7 AM Osaka mobile',
    raw: { ...FIXTURE_A, time_of_day: 7, city: 'Osaka', country: 'JP', device_type: 'mobile' },
    lane: 'jazz_funk',
    hash: '01329701fc8566ab7e686a5d08d10ef9d196dfffab3b851ba39fec07d97c52f8',
    totalScore: 5.9373,
    runnerUp: 'mellow_groove',
  },
];

console.log('\nMoment sound lanes — hash test vectors');
for (const vector of VECTORS) {
  console.log(`  ${vector.lane.padEnd(13)} ${vector.hash.slice(0, 16)}…  ${vector.name}`);
}
console.log('');

test('lanes: eight pinned hash vectors resolve to their lane and hash', () => {
  assert.ok(VECTORS.length >= 6, 'at least six vectors');
  assert.deepEqual(new Set(VECTORS.map((v) => v.lane)), new Set(SOUND_LANES), 'every lane appears in the vectors');
  for (const vector of VECTORS) {
    const picked = selectSoundLane(vector.raw);
    assert.equal(picked.hash, vector.hash, `${vector.name}: hash drifted`);
    assert.equal(picked.hash, soundLaneHash(vector.raw), `${vector.name}: soundLaneHash disagrees`);
    assert.equal(picked.lane, vector.lane, `${vector.name}: lane drifted`);
    assert.equal(picked.runnerUp.lane, vector.runnerUp, `${vector.name}: runner-up drifted`);
    if (vector.totalScore !== null) {
      assert.equal(picked.totalScore, vector.totalScore, `${vector.name}: winning score drifted`);
    }
    assert.equal(picked.scores[0].lane, picked.lane, `${vector.name}: ranking disagrees with the winner`);
    assert.equal(picked.scores[0].totalScore, picked.totalScore);
  }
});

test('lanes: changing only device type flips the lane (vector 1 -> vector 2)', () => {
  const desktop = selectSoundLane(VECTORS[0].raw);
  const tablet = selectSoundLane(VECTORS[1].raw);
  assert.equal(desktop.lane, 'mellow_groove');
  assert.equal(tablet.lane, 'soul_jazz');
  assert.notEqual(desktop.lane, tablet.lane);
  // Every other input is identical, so only the device term can have moved.
  const a = canonicalLaneInputs(VECTORS[0].raw);
  const b = canonicalLaneInputs(VECTORS[1].raw);
  for (const key of LANE_INPUT_KEYS) {
    if (key === 'device_type') assert.notDeepEqual(a[key], b[key]);
    else assert.deepEqual(a[key], b[key], `${key} must be identical in a device-only flip`);
  }
  // And the same device record always picks the same lane, rebuilt from a JSON round trip.
  const roundTripped = JSON.parse(JSON.stringify(VECTORS[1].raw));
  assert.equal(selectSoundLane(roundTripped).lane, tablet.lane);
  assert.equal(selectSoundLane(roundTripped).hash, tablet.hash);
});

test('lanes: changing only city flips the lane (vector 4 -> vector 5)', () => {
  const tokyo = selectSoundLane(VECTORS[3].raw);
  const capeCoral = selectSoundLane(VECTORS[4].raw);
  assert.equal(tokyo.lane, 'city_pop');
  assert.equal(capeCoral.lane, 'soul_jazz');
  const a = canonicalLaneInputs(VECTORS[3].raw);
  const b = canonicalLaneInputs(VECTORS[4].raw);
  for (const key of LANE_INPUT_KEYS) {
    if (key === 'city') assert.notDeepEqual(a[key], b[key]);
    else assert.deepEqual(a[key], b[key], `${key} must be identical in a city-only flip`);
  }
});

test('lanes: canonical values normalise the way the seed does', () => {
  // 24.0 and 0.0 are the same hour; whitespace/case and Unicode form are normalised away.
  assert.deepEqual(
    canonicalLaneInputs(withOverrides(FIXTURE_A, { time_of_day: 24 })),
    canonicalLaneInputs(withOverrides(FIXTURE_A, { time_of_day: 0 })),
  );
  assert.deepEqual(
    canonicalLaneInputs(withOverrides(FIXTURE_A, { city: '  dania beach ', country: 'us' })),
    canonicalLaneInputs(withOverrides(FIXTURE_A, { city: 'Dania Beach', country: 'US' })),
  );
  assert.deepEqual(
    canonicalLaneInputs({ ...FIXTURE_A, message: 'quiet ocean breeze tonight  ' }),
    canonicalLaneInputs(FIXTURE_A),
  );
  assert.notDeepEqual(
    canonicalLaneInputs({ ...FIXTURE_A, message: 'quiet ocean breeze tonight!' }),
    canonicalLaneInputs(FIXTURE_A),
  );
  // Missing / unknown device type is a desktop, and every key is always present.
  assert.equal(normalizeDeviceType(undefined), 'desktop');
  assert.equal(normalizeDeviceType('WATCH'), 'desktop');
  assert.equal(normalizeDeviceType(' MOBILE '), 'mobile');
  assert.deepEqual(Object.keys(canonicalLaneInputs({})).sort(), LANE_INPUT_KEYS.slice().sort());
  // The version string is part of the hash: a new version can never reuse an old pick.
  assert.notEqual(soundLaneHash(FIXTURE_A, 'v1.2.0'), soundLaneHash(FIXTURE_A, 'v1.1.0'));
});

// ---------- 3. the weights are the derivation ----------

test('lanes: score = weight x hashed value, shares sum to 1, the winner is the argmax', () => {
  const picked = selectSoundLane(VECTORS[0].raw);
  assert.equal(picked.contributions.length, 11);
  assert.deepEqual(picked.contributions.map((c) => c.key), LANE_INPUT_KEYS);
  let scoreSum = 0;
  let shareSum = 0;
  for (const entry of picked.contributions) {
    assert.equal(entry.weight, LANE_WEIGHTS[entry.key]);
    assert.ok(entry.value >= 0 && entry.value < 1, `${entry.key} value in [0,1)`);
    assert.ok(Math.abs(entry.score - entry.weight * entry.value) < 0.0002, `${entry.key} score = weight x value`);
    assert.ok(Math.abs(entry.share - entry.score / picked.totalScore) < 0.0002, `${entry.key} share`);
    scoreSum += entry.score;
    shareSum += entry.share;
  }
  assert.ok(Math.abs(scoreSum - picked.totalScore) < 0.002, 'the contributions add up to the winning score');
  assert.ok(Math.abs(shareSum - 1) < 0.002, 'shares sum to 1');
  // The winner's total is the highest of the six, and the runner-up is second.
  const totals = picked.scores.map((s) => s.totalScore);
  assert.equal(totals.length, 6);
  assert.deepEqual(totals.slice().sort((a, b) => b - a), totals);
  assert.equal(picked.scores[0].lane, picked.lane);
  assert.equal(picked.scores[1].lane, picked.runnerUp.lane);
});

// ---------- 4. every input can change the lane ----------

test('lanes: any single input change can change the lane', () => {
  // For each of the eleven inputs there is a record where changing only that input flips the
  // pick. The grid is fixed, so this is reproducible, not random.
  const bases = [];
  for (const base of [FIXTURE_A, FIXTURE_B, FIXTURE_C]) {
    for (const hour of [6, 7, 9, 11, 13, 17, 20, 23]) {
      for (const [city, country] of [['Tokyo', 'JP'], ['Osaka', 'JP'], ['Cape Coral', 'US'], ['Melbourne', 'AU']]) {
        for (const device of ['desktop', 'mobile', 'tablet']) {
          bases.push({ ...base, time_of_day: hour, city, country, device_type: device });
        }
      }
    }
  }
  const sweeps = {
    time_of_day: Array.from({ length: 24 }, (_, i) => i + 0.5),
    temperature_c: [-10, -4, 0, 4, 8, 12, 16, 20, 24, 28, 32, 38],
    cloud_cover_pct: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    rain_mm: [0, 0.5, 1, 2, 3, 4, 5, 6, 8, 12, 20],
    wind_kph: [0, 2, 5, 9, 14, 20, 26, 34, 44, 60],
    city: [
      ['Tokyo', 'JP'],
      ['Osaka', 'JP'],
      ['Cape Coral', 'US'],
      ['Lisbon', 'PT'],
      ['Melbourne', 'AU'],
      ['Seoul', 'KR'],
      ['Lagos', 'NG'],
      ['Reykjavik', 'IS'],
      ['Bogota', 'CO'],
      ['Paris', 'FR'],
      ['Austin', 'US'],
      ['Dania Beach', 'US'],
    ],
    message: [
      '',
      'a',
      'quiet ocean breeze tonight',
      'WAIT!!! ARE YOU SEEING THIS?? 🌧️🌧️🌧️',
      'Slow morning, loud rain.\nStay a while 🌧️',
      'x'.repeat(140),
    ],
    rhythm: [
      { duration_ms: 0, key_intervals_ms: [], backspaces: 0, char_count: 0 },
      { duration_ms: 2000, key_intervals_ms: [80, 90, 85, 95], backspaces: 0, char_count: 20 },
      { duration_ms: 9800, key_intervals_ms: [220, 640, 95, 110, 520, 88, 1300], backspaces: 4, char_count: 38 },
      { duration_ms: 30000, key_intervals_ms: [1400, 1400, 1400], backspaces: 9, char_count: 20 },
    ],
    moon_phase: Array.from({ length: 20 }, (_, i) => i / 20),
    season: ['spring', 'summer', 'autumn', 'winter'],
    device_type: ['mobile', 'tablet', 'desktop'],
  };
  const apply = (base, key, value) =>
    key === 'city' ? { ...base, city: value[0], country: value[1] } : { ...base, [key]: value };

  assert.deepEqual(Object.keys(sweeps).sort(), LANE_INPUT_KEYS.slice().sort(), 'every lane input is swept');
  for (const [key, values] of Object.entries(sweeps)) {
    let flipped = null;
    for (const base of bases) {
      const before = selectSoundLane(base);
      for (const value of values) {
        const after = selectSoundLane(apply(base, key, value));
        if (after.lane !== before.lane) {
          flipped = `${before.lane} -> ${after.lane}`;
          break;
        }
      }
      if (flipped) break;
    }
    assert.ok(flipped, `${key}: no single-input change ever moved the lane in the sweep`);
    console.log(`  flip ${key.padEnd(16)} ${flipped}`);
  }
});

// ---------- 5. the sound recipe and its snapshot hash ----------

const SOUND_SNAPSHOT = {
  A: '224f0fe61316025f47bdc460c5ffc3e5ef5d79e1559a64f60b9771e3504926a8',
  B: '3feefeb53347bf2a7000b76436366e1c81f147267797dd546a1c1987b8f5f966',
  C: '94e44388c64d1e3ab091361b81f33c1d07b75ff1e6659d7a1444f4989ac6c751',
};
const V11_GOLDEN = {
  A: {
    seed: '68f0da626588e3d4ad15fa0b2b8c4eaec013f940fc9bf9c643085c0da5327ed4',
    soundSeed: '258b828c36e51cff0f7402c62b424ce148fb3045c62ed973e125920a30c37f80',
    paletteHash: '2ab7c72b139d0712ee6ed84832b03d2a959c495121b25f9adad0934892468f78',
    lane: 'mellow_groove',
    laneHash: '6524f3067e78f63b57e7b282ee01e9f1cd87f416ecf2f389006f622cbe2ee45c',
  },
  B: {
    seed: 'dc3e84de62e53e8d4d80ae8b648a54b1d07c54e776bf4c8143b70acaf837cf49',
    soundSeed: '32bb0c6e99f7974f16cd44fe3bb739f9c52004de5031b85d638aed65092c3bc1',
    paletteHash: 'cace9b2642028f292ea5a8b21f10b69d58cfeca07b18ca670795330f7ef0b580',
    lane: 'city_pop',
    laneHash: 'dc11a0cf59d8fca4f83b2b7ef62d651b829bff7c07fc0e0b0e8183d974073a80',
  },
  C: {
    seed: 'f9e5b834942242b23a97c337827f8d6b19c45094a95c7115283030429b7c1a22',
    soundSeed: '40907001f0afc055749589983cc2f49177a844dcc8352a482c4578f7e5e5334a',
    paletteHash: 'd025f61e2d04e2b4e7711778226de07c2d4fb618fe3f92154b7cc3779ed915d1',
    lane: 'city_pop',
    laneHash: 'da040a52227c1b7dd80166d607473e83cea0ee233c74968979c643785f2b6697',
  },
};

test('sound: the audio parameter snapshot hashes pin exact values per fixture', () => {
  for (const [name, fixture] of Object.entries({ A: FIXTURE_A, B: FIXTURE_B, C: FIXTURE_C })) {
    const recipe = buildRecipe(fixture);
    assert.equal(sha256(JSON.stringify(recipe.sound)), SOUND_SNAPSHOT[name], `fixture ${name}: sound parameters drifted`);
    assert.equal(recipe.sound.selection.hash, V11_GOLDEN[name].laneHash);
    assert.equal(recipe.sound.lane, V11_GOLDEN[name].lane);
    console.log(`  snapshot ${name}: ${SOUND_SNAPSHOT[name].slice(0, 16)}… (${recipe.sound.lane})`);
  }
});

test('sound: every groove element is present and in range', () => {
  for (const fixture of [FIXTURE_A, FIXTURE_B, FIXTURE_C]) {
    const recipe = buildRecipe(fixture);
    const sound = recipe.sound;
    const lane = LANES[sound.laneIndex];
    assert.equal(sound.engine, 'vinyl-bar-v2');
    assert.equal(sound.laneLabel, lane.label);
    // Tempo: the lane roll sits inside the lane's BPM range, and the night duration factor only
    // slows it (base = tempoBpm * tempoMultiplier must be back inside the lane range).
    const baseTempo = sound.tempoBpm * sound.night.tempoMultiplier;
    assert.ok(baseTempo >= lane.bpm[0] - 0.06 && baseTempo <= lane.bpm[1] + 0.06, 'base tempo in lane range');
    assert.ok(sound.tempoBpm <= baseTempo + 0.011, 'night never speeds the tempo up');
    assert.equal(sound.night.tempoMultiplier, nightScore(recipe.sky.brightness).tempoMultiplier);
    assert.equal(sound.night.pitchMultiplier, nightScore(recipe.sky.brightness).pitchMultiplier);
    assert.equal(sound.swing, lane.swing);
    // a key, and four chords from the warm voicing set (no bare fifth)
    assert.ok(Number.isInteger(sound.keyMidi) && sound.keyMidi >= 41 && sound.keyMidi <= 50);
    assert.equal(sound.chords.length, 4);
    for (const chord of sound.chords) {
      assert.ok(['maj7', 'm9', 'add9'].includes(chord.quality), `${chord.name} quality`);
      assert.deepEqual(chord.midi, VOICING_INTERVALS[chord.quality].map((iv) => sound.keyMidi + 12 + chord.degree + iv));
      assert.ok(chord.midi.every((n) => n >= 48 && n <= 96), `${chord.name} sits in the Rhodes register`);
    }
    assert.equal(sound.chordSteps.length, 8);
    // bass: one bar of 8th steps x 4 bars, at least one note per bar
    assert.equal(sound.bass.events.length, 32);
    for (let bar = 0; bar < 4; bar++) {
      assert.ok(sound.bass.events.slice(bar * 8, bar * 8 + 8).some(Boolean), `bar ${bar} has a bass note`);
    }
    // drums: 16-step grid per voice
    for (const voice of ['kick', 'snare', 'hat']) {
      assert.equal(sound.drums[voice].length, 16, `${voice} pattern length`);
      assert.ok(sound.drums[voice].some((v) => v > 0), `${voice} has at least one hit`);
      assert.ok(sound.drums[voice].every((v) => v >= 0 && v <= 1));
    }
    // wah/filter motion, vinyl bed, room
    assert.ok(sound.wah.baseHz >= 120 && sound.wah.baseHz <= 8000);
    assert.ok(sound.wah.rateHz > 0 && sound.wah.depth > 0);
    assert.equal(sound.vinyl.crackleSteps.length, 32);
    assert.ok(sound.vinyl.crackleLevel > 0 && sound.vinyl.hissLevel > 0);
    assert.ok(sound.vinyl.wowDepth > 0 && sound.vinyl.wowRateHz > 0, 'wow');
    assert.ok(sound.vinyl.flutterDepth > 0 && sound.vinyl.flutterRateHz > 0, 'flutter');
    assert.ok(sound.reverb.decaySec >= 1 && sound.reverb.decaySec <= 3, 'a short room, not a cathedral tail');
    assert.ok(sound.reverb.wet > 0 && sound.reverb.wet < 0.4);
    assert.ok(sound.level > 0 && sound.level <= 1);
  }
  // Two different lanes really do render different parameters.
  const a = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 7, city: 'Tokyo', country: 'JP', device_type: 'desktop' }));
  const b = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 7, city: 'Tokyo', country: 'JP', device_type: 'tablet' }));
  assert.notEqual(a.sound.lane, b.sound.lane);
  assert.notEqual(JSON.stringify(a.sound.chords), JSON.stringify(b.sound.chords));
  assert.notEqual(a.sound.tempoBpm, b.sound.tempoBpm);
});

// ---------- 6. the dwell drum gate ----------

test('dwell: the threshold is 20 s and the gate is a plain comparison', () => {
  assert.equal(DEFAULT_DWELL_THRESHOLD_SEC, 20);
  assert.equal(isDwellReached(0), false);
  assert.equal(isDwellReached(19.999), false);
  assert.equal(isDwellReached(20), true);
  assert.equal(isDwellReached(20.001), true);
  assert.equal(isDwellReached(0, 0), true);
  assert.equal(isDwellReached(5, 10), false);
  assert.equal(isDwellReached(Number.NaN, 20), false);
  assert.equal(isDwellReached(30, undefined), true, 'a missing threshold falls back to 20 s');
});

test('dwell: the gate defaults to 20 s, honours the stored values, and never re-seeds the lane', () => {
  const base = { ...FIXTURE_A, time_of_day: 7, city: 'Tokyo', country: 'JP', device_type: 'desktop' };
  // A non-native lane (mellow groove) waits for the threshold.
  const before = dwellGate(base, false);
  assert.deepEqual(before, { thresholdSec: 20, dwellSec: 0, reached: false, drumsNative: false, drumsOn: false });
  const after = dwellGate({ ...base, dwell_sec: 25 }, false);
  assert.equal(after.reached, true);
  assert.equal(after.drumsOn, true);
  // Stored threshold wins over the default.
  assert.equal(dwellGate({ ...base, dwell_threshold_sec: 45, dwell_sec: 25 }, false).drumsOn, false);
  assert.equal(dwellGate({ ...base, dwell_threshold_sec: 45, dwell_sec: 45 }, false).drumsOn, true);
  // Native lanes (boom-bap, soft house) play drums from the start, gate or not.
  assert.equal(dwellGate(base, true).drumsOn, true);
  assert.equal(dwellGate(base, true).drumsNative, true);
  // Junk is bounded, never throws.
  assert.equal(dwellGate({ ...base, dwell_sec: -5 }, false).dwellSec, 0);
  assert.equal(dwellGate({ ...base, dwell_sec: 1e9 }, false).dwellSec, 86400);
  assert.equal(dwellGate(null, false).thresholdSec, 20);

  // The gate changes ONLY the drum layer: lane, hash, seed, chords, bass, tempo are identical.
  const dry = buildRecipe({ ...base, dwell_sec: 3, dwell_threshold_sec: 20 });
  const stayed = buildRecipe({ ...base, dwell_sec: 42, dwell_threshold_sec: 20 });
  assert.equal(dry.sound.dwell.drumsOn, false);
  assert.equal(stayed.sound.dwell.drumsOn, true);
  assert.equal(stayed.sound.lane, dry.sound.lane, 'dwell must not change the lane');
  assert.equal(stayed.sound.selection.hash, dry.sound.selection.hash, 'dwell must not change the pick hash');
  assert.equal(stayed.seed, dry.seed, 'dwell must not re-seed');
  const strip = (sound) => JSON.stringify({ ...sound, dwell: null, selection: { ...sound.selection } });
  assert.equal(strip(stayed.sound).replace(stayed.sound.lane, ''), strip(dry.sound).replace(dry.sound.lane, ''));
  const { dwell: _d1, ...restDry } = dry.sound;
  const { dwell: _d2, ...restStayed } = stayed.sound;
  assert.equal(JSON.stringify(restDry), JSON.stringify(restStayed), 'only sound.dwell may differ');
  // Replay rebuilds the identical timeline from the stored values.
  const replayed = buildRecipe({ ...base, dwell_sec: 42, dwell_threshold_sec: 20 });
  assert.equal(JSON.stringify(replayed.sound), JSON.stringify(stayed.sound));
  // A native lane keeps drums on at 0 s.
  const native = buildRecipe({ ...base, time_of_day: 6, city: 'Melbourne', country: 'AU', device_type: 'mobile', dwell_sec: 0 });
  assert.equal(native.sound.dwell.drumsNative, true);
  assert.equal(native.sound.dwell.drumsOn, true);
});

// ---------- 7. the v1.1.0 recipe ----------

test('v1.1.0: same picture, palette and visual seed as v1.0.0, new sound, no cathedral audio block', () => {
  assert.equal(GENERATOR_VERSION, 'v1.1.0');
  for (const [name, fixture] of Object.entries({ A: FIXTURE_A, B: FIXTURE_B, C: FIXTURE_C })) {
    const v1 = buildV1(fixture);
    const v11 = buildRecipe(fixture);
    // visual fields are the exact same objects (v1.0.0 fields never move)
    for (const field of ['palette', 'sky', 'temperatureShift', 'haze', 'grain', 'wind', 'layout', 'scale', 'pulse', 'halo', 'motif', 'midnightWash', 'stormFlash', 'rareTraits', 'mood', 'rhythm', 'seed']) {
      assert.equal(JSON.stringify(v11[field]), JSON.stringify(v1[field]), `fixture ${name}: ${field} drifted from v1.0.0`);
    }
    assert.equal(v11.paletteHash, v1.paletteHash, `fixture ${name}: palette hash must match v1.0.0`);
    assert.equal(v11.paletteHash, V11_GOLDEN[name].paletteHash);
    assert.equal(v11.generatorVersion, 'v1.1.0');
    // The visual seed is the v1.0.0 seed: device type never enters the picture. Device type only
    // enters the separate sound seed.
    assert.equal(v11.seed, V11_GOLDEN[name].seed);
    assert.equal(v11.seed, v1.seed);
    assert.equal(v11.seed, deriveSeed(fixture));
    assert.equal(v11.soundSeed, V11_GOLDEN[name].soundSeed);
    assert.equal(v11.soundSeed, deriveSoundSeed(fixture));
    assert.notEqual(v11.soundSeed, v11.seed, 'the sound seed is its own stream');
    assert.equal('audio' in v11, false, 'v1.1.0 carries sound, not the v1.0.0 audio block');
    assert.ok(v11.sound && v11.soundExplanation);
    // The v1.0.0 generator is untouched: its own seed is still the frozen golden.
    assert.equal(v1.seed, name === 'A' ? '68f0da626588e3d4ad15fa0b2b8c4eaec013f940fc9bf9c643085c0da5327ed4' : v1.seed);
  }
});

test('v1.1.0: device type never changes a pixel; it only joins the sound seed and the sound', () => {
  const desktop = buildRecipe({ ...FIXTURE_A, device_type: 'desktop' });
  const mobile = buildRecipe({ ...FIXTURE_A, device_type: 'mobile' });
  const tablet = buildRecipe({ ...FIXTURE_A, device_type: 'tablet' });
  // Same picture, palette and visual seed for every device (renderFrame reads recipe.seed only).
  for (const other of [mobile, tablet]) {
    assert.equal(other.seed, desktop.seed, 'device type must not change the visual seed');
    assert.equal(other.paletteHash, desktop.paletteHash);
    for (const field of ['sky', 'palette', 'grain', 'wind', 'haze', 'halo', 'motif', 'layout', 'scale', 'pulse', 'stormFlash']) {
      assert.equal(JSON.stringify(other[field]), JSON.stringify(desktop[field]), `device type changed visual ${field}`);
    }
  }
  // The device types are still three distinct sound identities.
  assert.equal(new Set([desktop.soundSeed, mobile.soundSeed, tablet.soundSeed]).size, 3);
  assert.equal(deriveSeed({ ...FIXTURE_A, device_type: 'mobile' }), deriveSeed({ ...FIXTURE_A, device_type: 'desktop' }));
});

test('v1.1.0: device type joins the sound seed; the other ten inputs hash exactly as v1.0.0 did', () => {
  const v1 = buildV1(FIXTURE_A).seed;
  const desktop = deriveSoundSeed({ ...FIXTURE_A, device_type: 'desktop' });
  const mobile = deriveSoundSeed({ ...FIXTURE_A, device_type: 'mobile' });
  const tablet = deriveSoundSeed({ ...FIXTURE_A, device_type: 'tablet' });
  assert.equal(new Set([desktop, mobile, tablet]).size, 3, 'each device type is its own sound identity');
  assert.equal(deriveSoundSeed(FIXTURE_A), desktop, 'a missing device type is a desktop');
  // The v1.0.0 seed is still legible inside the v1.1.0 sound-seed input, so v1.0.0 is not disturbed.
  assert.equal(
    deriveSoundSeed({ ...FIXTURE_A, device_type: 'desktop' }),
    createHash('sha256').update(JSON.stringify(['v1.1.0', v1, 'desktop', 'sound'])).digest('hex'),
  );
  // Unknown / extra fields still change nothing.
  const noisy = buildRecipe({ ...FIXTURE_A, screen: { width: 1 }, viewport: { w: 2 }, dark_mode: true, device: { type: 'mobile' } });
  assert.equal(noisy.seed, buildRecipe(FIXTURE_A).seed);
  assert.equal(noisy.soundSeed, buildRecipe(FIXTURE_A).soundSeed);
  assert.equal(JSON.stringify(noisy.sound), JSON.stringify(buildRecipe(FIXTURE_A).sound));
});

test('v1.1.0: the explanation rows and the plain-language sound row describe what the code computes', () => {
  const recipe = buildRecipe(FIXTURE_A);
  assert.equal(recipe.explanations.length, 11);
  assert.deepEqual(recipe.explanations.map((row) => row.key), [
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
  const device = recipe.explanations.find((row) => row.key === 'device_type');
  assert.equal(device.label, 'Device');
  assert.equal(device.valueLabel, 'Desktop');
  assert.match(device.effectText, /weight 0\.8/);
  // Every input row states its own weight, and the three cathedral sentences are gone.
  for (const row of recipe.explanations) {
    const weight = LANE_WEIGHTS[row.key];
    assert.ok(row.effectText.includes(`weight ${weight}`), `${row.key} must state its weight`);
    assert.equal(/cathedral|deeper and slower|chords sound/i.test(row.effectText), false, `${row.key} still describes the v1 score`);
  }

  const sound = recipe.soundExplanation;
  assert.equal(sound.key, 'sound');
  assert.equal(sound.label, 'Sound');
  assert.equal(sound.valueLabel, recipe.sound.laneLabel);
  assert.equal(sound.lane, recipe.sound.lane);
  assert.equal(sound.hash, recipe.sound.selection.hash);
  assert.equal(sound.contributions.length, 11);
  // Contributions are the same numbers the pick used, sorted by how much they added.
  const byKey = Object.fromEntries(selectSoundLane(FIXTURE_A).contributions.map((c) => [c.key, c]));
  for (const entry of sound.contributions) {
    assert.equal(entry.weight, LANE_WEIGHTS[entry.key]);
    assert.equal(entry.score, byKey[entry.key].score);
    assert.equal(entry.share, byKey[entry.key].share);
    assert.ok(entry.text.includes(`weight ${entry.weight}`), `${entry.key} text`);
    assert.ok(entry.detail.includes(`${Math.round(entry.share * 100)}%`));
    assert.equal(entry.text.startsWith(entry.label), true);
  }
  const sorted = sound.contributions.map((c) => c.score).slice().sort((a, b) => b - a);
  assert.deepEqual(sound.contributions.map((c) => c.score), sorted, 'largest contribution first');
  // The lane name and the dwell rule are stated in plain words.
  assert.ok(sound.effectText.includes(recipe.sound.laneLabel));
  assert.ok(sound.effectText.includes(recipe.sound.selection.runnerUp.laneLabel));
  assert.match(sound.dwellText, /Drums/);
  assert.match(sound.dwellText, /never change which lane is picked/);
  assert.equal(sound.dwell.thresholdSec, 20);
});

// ---------- 8. the vinyl-bar module ----------

test('audio: the vinyl-bar module imports in Node without touching window and exposes its controller', () => {
  const audio = createVinylBarAudio();
  for (const method of [
    'attachGestureUnlock',
    'startFromGesture',
    'notifyToneReady',
    'holdSilent',
    'updateRecipe',
    'setMuted',
    'isMuted',
    'getState',
    'getActivation',
    'getLastError',
    'getLevel',
    'getLane',
    'setDrumsOn',
    'freezeDrums',
    'resetDrumsGate',
    'getDrumsOn',
    'hasPendingIntent',
    'getRumbleLevel',
    'dispose',
  ]) {
    assert.equal(typeof audio[method], 'function', `vinyl-bar audio is missing ${method}()`);
  }
  assert.equal(audio.getState(), 'idle');
  assert.equal(audio.isMuted(), false);
  assert.equal(audio.getDrumsOn(), false);
  // No gesture has happened: setting a recipe, muting and opening the gate must be inert.
  audio.updateRecipe(buildRecipe(FIXTURE_A));
  audio.setDrumsOn(true);
  audio.setMuted(true);
  assert.equal(audio.isMuted(), true);
  audio.setMuted(false);
  audio.dispose();
  assert.equal(audio.getState(), 'disposed');

  // Purely synthesized: no audio files, no IR samples, no URLs, no network.
  const source = readFileSync(join(ROOT, 'src/audio/vinyl-bar.js'), 'utf8');
  assert.equal(/https?:\/\//.test(source), false, 'vinyl-bar.js must not reference any URL');
  assert.equal(/\.(mp3|ogg|wav|m4a|aiff|flac)\b/i.test(source), false, 'vinyl-bar.js must not reference audio files');
  assert.equal(/fetch\(|XMLHttpRequest/.test(source), false, 'vinyl-bar.js must not fetch anything');
  assert.ok(source.includes('pointerdown') && source.includes('keydown'), 'first-gesture unlock listens to pointerdown + keydown');
});

test('audio: the controller reads every lever from recipe.sound', () => {
  const source = readFileSync(join(ROOT, 'src/audio/vinyl-bar.js'), 'utf8');
  for (const field of [
    'tempoBpm',
    'swing',
    'chords',
    'chordSteps',
    'bass',
    'drums',
    'kick',
    'snare',
    'hat',
    'wah',
    'baseHz',
    'rateHz',
    'vinyl',
    'crackleSteps',
    'crackleLevel',
    'hissLevel',
    'wowRateHz',
    'wowDepth',
    'flutterRateHz',
    'flutterDepth',
    'reverb',
    'level',
    'dwell',
    'rareEffects',
    'full_moon',
    'local_midnight',
    'thunderstorm',
  ]) {
    assert.ok(source.includes(field), `vinyl-bar.js never reads sound.${field}`);
  }
  assert.ok(source.includes('T.Vibrato') || source.includes('new T.Vibrato'), 'wow/flutter must be procedurally generated');
  assert.ok(source.includes('T.AutoFilter'), 'filter/wah must be a Tone.AutoFilter');
  assert.equal(source.includes('createCathedralAudio'), false, 'the v1 score is never created here');
  // The corrected levers are read from the recipe, not hardcoded.
  for (const field of ['decaySec', 'pitchMultiplier', 'getTimelineSeconds', 'notifyToneReady', 'freezeDrums']) {
    assert.ok(source.includes(field), `vinyl-bar.js never reads ${field}`);
  }
});

// ---------- 9. the controller: activation intent, drums freeze, shared timeline ----------

function makeFakeTone(options = {}) {
  const instances = [];
  const listeners = { pointerdown: [], keydown: [] };
  const param = () => ({
    value: 0,
    ramps: [],
    rampTo(value, time) {
      this.value = value;
      this.ramps.push([value, time]);
    },
  });
  const node = (name, extra = {}) => {
    const created = {
      name,
      connected: [],
      connect(target) {
        created.connected.push(target);
        return target;
      },
      toDestination() {
        return created;
      },
      dispose() {},
      start() {
        return created;
      },
      stop() {},
      triggerAttackRelease() {},
      ...extra,
    };
    instances.push(created);
    return created;
  };
  const transport = { bpm: param(), swing: 0, swingSubdivision: '8n', stop() {}, start() {} };
  const setContexts = [];
  let startCalls = 0;
  const Tone = {
    start() {
      startCalls += 1;
      return typeof options.start === 'function' ? options.start(startCalls) : Promise.resolve();
    },
    // `setContext(new Context({ context: rawAudioContext }))` — how the controller adopts the
    // AudioContext a pre-hydration gesture unlocked.
    Context: function Context(contextOptions) {
      this.context = contextOptions && contextOptions.context ? contextOptions.context : null;
      this.name = 'Context';
    },
    setContext(context) {
      setContexts.push(context);
    },
    getTransport: () => transport,
    FMSynth: function FMSynth() {},
    Limiter: function Limiter() {
      return node('Limiter');
    },
    Gain: function Gain(initial) {
      return node('Gain', { gain: param(), initial });
    },
    Analyser: function Analyser(opts) {
      return node('Analyser', { options: opts, getValue: () => new Float32Array(256) });
    },
    Vibrato: function Vibrato(opts) {
      return node('Vibrato', { options: opts, frequency: param(), depth: param() });
    },
    Reverb: function Reverb(opts) {
      return node('Reverb', { options: opts, wet: param(), ready: Promise.resolve() });
    },
    AutoFilter: function AutoFilter(opts) {
      const filter = node('AutoFilter', { options: opts });
      filter.baseFrequency = 0;
      filter.octaves = 0;
      filter.depth = param();
      filter.frequency = param();
      filter.filter = { Q: param() };
      return filter;
    },
    PolySynth: function PolySynth() {
      return node('PolySynth');
    },
    Synth: function Synth() {
      return node('Synth');
    },
    MonoSynth: function MonoSynth() {
      return node('MonoSynth');
    },
    MembraneSynth: function MembraneSynth() {
      return node('MembraneSynth');
    },
    NoiseSynth: function NoiseSynth() {
      return node('NoiseSynth');
    },
    Filter: function Filter() {
      return node('Filter');
    },
    Noise: function Noise() {
      return node('Noise');
    },
    Sequence: function Sequence() {
      return node('Sequence', { events: [] });
    },
  };
  const document = {
    addEventListener(type, fn) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      listeners[type] = (listeners[type] || []).filter((entry) => entry !== fn);
    },
  };
  const window = { Tone };
  return {
    Tone,
    window,
    document,
    listeners,
    instances,
    transport,
    setContexts,
    get startCalls() {
      return startCalls;
    },
  };
}

/** Install a fake browser for one test and always restore the Node globals afterwards. */
async function withFakeBrowser(fake, run) {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = fake.window;
  globalThis.document = fake.document;
  try {
    return await run();
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}

/** Drain the microtasks a start attempt awaits (Tone.start, reverb.ready). */
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A real DOM keydown, as the browser delivers it to the controller's document gesture listener.
 * The controller only accepts `isTrusted === true` (a script-dispatched event is not activation),
 * so every simulated gesture has to carry the flag a browser would set.
 */
const trustedKeydown = () => ({ type: 'keydown', isTrusted: true });
const untrustedKeydown = () => ({ type: 'keydown', isTrusted: false });
const untrustedPointerdown = () => ({ type: 'pointerdown', isTrusted: false });

/** Deliver an event the way the document listener would see it (all bound listeners, capture). */
function fireControllerGesture(fake, type, event) {
  for (const listener of [...(fake.listeners[type] || [])]) listener(event);
}

test('controller: script-dispatched keydown/pointerdown is ignored before and after Tone is ready', async () => {
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  try {
    await withFakeBrowser(fake, async () => {
      audio.updateRecipe(buildRecipe(FIXTURE_B));
      audio.attachGestureUnlock();
      // Before Tone is ready: an untrusted event must not even remember an intent.
      delete fake.window.Tone;
      fireControllerGesture(fake, 'keydown', untrustedKeydown());
      fireControllerGesture(fake, 'pointerdown', untrustedPointerdown());
      fireControllerGesture(fake, 'keydown', { type: 'keydown' });
      fireControllerGesture(fake, 'pointerdown', undefined);
      assert.equal(audio.getState(), 'idle', 'untrusted input must not enter waiting/starting');
      assert.equal(audio.hasPendingIntent(), false, 'untrusted input must not leave a pending intent');
      assert.equal(audio.getLevel(), 0, 'untrusted input produces no output');
      assert.equal(fake.startCalls, 0);
      assert.equal(fake.listeners.keydown.length, 1, 'the guard keeps the trusted listeners bound');
      assert.equal(fake.listeners.pointerdown.length, 1);

      // After Tone is ready: the same script-dispatched events are still ignored, even though a
      // start would now succeed (the gate must not depend on browser autoplay policy).
      fake.window.Tone = fake.Tone;
      audio.notifyToneReady();
      await settle();
      assert.equal(audio.getState(), 'idle', 'notifyToneReady without a trusted intent changes nothing');
      assert.equal(fake.startCalls, 0);
      fireControllerGesture(fake, 'keydown', untrustedKeydown());
      fireControllerGesture(fake, 'pointerdown', untrustedPointerdown());
      await settle();
      assert.equal(audio.getState(), 'idle');
      assert.equal(audio.hasPendingIntent(), false);
      assert.equal(audio.getLevel(), 0);
      assert.equal(fake.startCalls, 0);

      // A real event still opens the door: the guard drops untrusted input, not the entry point.
      fireControllerGesture(fake, 'keydown', trustedKeydown());
      await settle();
      assert.equal(audio.getState(), 'running');
      assert.equal(fake.startCalls, 1);
    });
  } finally {
    audio.dispose();
  }
});

test('cathedral controller: script-dispatched keydown/pointerdown is ignored before and after Tone is ready', async () => {
  const fake = makeFakeTone();
  const audio = createCathedralAudio();
  try {
    await withFakeBrowser(fake, async () => {
      audio.attachGestureUnlock();
      delete fake.window.Tone;
      fireControllerGesture(fake, 'keydown', untrustedKeydown());
      fireControllerGesture(fake, 'pointerdown', untrustedPointerdown());
      fireControllerGesture(fake, 'keydown', { type: 'keydown' });
      fireControllerGesture(fake, 'pointerdown', undefined);
      assert.equal(audio.getState(), 'idle', 'untrusted input must not enter waiting/starting');
      assert.equal(fake.startCalls, 0);
      assert.equal(fake.listeners.keydown.length, 1, 'the guard keeps the trusted listeners bound');
      assert.equal(fake.listeners.pointerdown.length, 1);

      fake.window.Tone = fake.Tone;
      audio.notifyToneReady();
      await settle();
      assert.equal(audio.getState(), 'idle');
      fireControllerGesture(fake, 'keydown', untrustedKeydown());
      fireControllerGesture(fake, 'pointerdown', untrustedPointerdown());
      await settle();
      assert.equal(audio.getState(), 'idle', 'untrusted input after Tone readiness changes nothing');
      assert.equal(fake.startCalls, 0);
    });
  } finally {
    audio.dispose();
  }
});

test('controller: a trusted gesture recorded while Tone loads starts the score when Tone arrives', async () => {
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  const recipe = buildRecipe(FIXTURE_B);
  try {
    await withFakeBrowser(fake, async () => {
      audio.updateRecipe(recipe);
      audio.attachGestureUnlock();
      // window.Tone is not there yet (QA-01: the bundle is held back): the gesture is remembered.
      delete fake.window.Tone;
      fake.listeners.keydown[0](trustedKeydown());
      assert.equal(audio.getState(), 'waiting');
      assert.equal(audio.hasPendingIntent(), true);
      assert.equal(fake.startCalls, 0);
      // The bundle lands: one deferred retry is enough, no second gesture.
      fake.window.Tone = fake.Tone;
      audio.notifyToneReady();
      assert.equal(audio.getState(), 'starting');
      await settle();
      assert.equal(audio.getState(), 'running');
      assert.equal(audio.hasPendingIntent(), false);
      assert.equal(fake.startCalls, 1);
      assert.equal(audio.getLane(), recipe.sound.lane);
      assert.equal(fake.listeners.keydown.length, 0, 'gesture listeners are released once running');
    });
  } finally {
    audio.dispose();
  }
});

test('controller: a rejected deferred unlock falls back to the next trusted gesture', async () => {
  const fake = makeFakeTone({
    start: (n) => (n === 1 ? Promise.reject(new Error('NotAllowedError: blocked')) : Promise.resolve()),
  });
  const audio = createVinylBarAudio();
  try {
    await withFakeBrowser(fake, async () => {
      audio.updateRecipe(buildRecipe(FIXTURE_B));
      audio.attachGestureUnlock();
      delete fake.window.Tone;
      fake.listeners.keydown[0](trustedKeydown());
      fake.window.Tone = fake.Tone;
      audio.notifyToneReady();
      await settle();
      assert.equal(audio.getState(), 'failed');
      assert.equal(audio.hasPendingIntent(), false);
      assert.match(audio.getLastError(), /NotAllowedError/);
      assert.equal(fake.listeners.keydown.length, 1, 'the trusted fallback stays available');
      // The next trusted gesture retries inside the event and succeeds.
      fake.listeners.keydown[0](trustedKeydown());
      await settle();
      assert.equal(audio.getState(), 'running');
      assert.equal(fake.startCalls, 2);
    });
  } finally {
    audio.dispose();
  }
});

test('controller: a deferred unlock that never settles falls back after the watchdog', async () => {
  const fake = makeFakeTone({
    start: (n) => (n === 1 ? new Promise(() => {}) : Promise.resolve()),
  });
  const audio = createVinylBarAudio();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await withFakeBrowser(fake, async () => {
      audio.updateRecipe(buildRecipe(FIXTURE_B));
      audio.attachGestureUnlock();
      delete fake.window.Tone;
      fake.listeners.keydown[0](trustedKeydown());
      fake.window.Tone = fake.Tone;
      audio.notifyToneReady();
      assert.equal(audio.getState(), 'starting');
      mock.timers.tick(3000);
      assert.equal(audio.getState(), 'failed');
      assert.equal(audio.hasPendingIntent(), false);
      // A new trusted gesture is not blocked by the stalled attempt.
      fake.listeners.keydown[0](trustedKeydown());
      await settle();
      assert.equal(audio.getState(), 'running');
      assert.equal(fake.startCalls, 2);
    });
  } finally {
    mock.timers.reset();
    audio.dispose();
  }
});

test('controller: dispose cancels a remembered gesture and any pending attempt', async () => {
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  await withFakeBrowser(fake, async () => {
    audio.updateRecipe(buildRecipe(FIXTURE_B));
    audio.attachGestureUnlock();
    delete fake.window.Tone;
    fake.listeners.keydown[0](trustedKeydown());
    assert.equal(audio.getState(), 'waiting');
    audio.dispose();
    fake.window.Tone = fake.Tone;
    audio.notifyToneReady();
    await settle();
    assert.equal(audio.getState(), 'disposed');
    assert.equal(audio.hasPendingIntent(), false);
    assert.equal(fake.startCalls, 0);
    assert.equal(fake.instances.length, 0, 'no audio graph was ever built');
  });
});

test('controller: the posted confirmation pins the stored drum gate and ignores the live timer', async () => {
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  const draft = buildRecipe(FIXTURE_B); // city pop: drums wait for the dwell threshold
  try {
    await withFakeBrowser(fake, async () => {
      assert.equal(draft.sound.dwell.drumsOn, false);
      audio.updateRecipe(draft);
      audio.startFromGesture();
      await settle();
      assert.equal(audio.getState(), 'running');
      assert.equal(audio.getDrumsOn(), false);
      // The live dwell timer opens the gate on the draft…
      audio.setDrumsOn(true);
      assert.equal(audio.getDrumsOn(), true);
      // …and the posted confirmation pins it back to the stored record's gate (drums off).
      audio.freezeDrums(false);
      assert.equal(audio.getDrumsOn(), false);
      audio.setDrumsOn(true); // a late live timer callback is ignored once frozen
      assert.equal(audio.getDrumsOn(), false);
      // Even a recipe claiming drums on cannot move the pinned confirmation gate.
      audio.updateRecipe(buildRecipe({ ...FIXTURE_B, dwell_sec: 25 }));
      assert.equal(audio.getDrumsOn(), false);
      // A retry hands the gate back to the recipe.
      audio.resetDrumsGate();
      assert.equal(audio.getDrumsOn(), true);
    });
  } finally {
    audio.dispose();
  }
});

test('controller: holdSilent keeps the output at zero until the replay gate releases it', async () => {
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  try {
    await withFakeBrowser(fake, async () => {
      audio.updateRecipe(buildRecipe(FIXTURE_B));
      audio.holdSilent(true);
      audio.startFromGesture(); // the replay tap: the context starts inside this event
      await settle();
      assert.equal(audio.getState(), 'running');
      const limiter = fake.instances.find((instance) => instance.name === 'Limiter');
      const master = fake.instances.find((instance) => instance.name === 'Gain' && instance.connected.includes(limiter));
      assert.ok(master, 'masterGain feeds the limiter');
      const lastGain = () => master.gain.ramps[master.gain.ramps.length - 1][0];
      assert.equal(lastGain(), 0, 'the graph is running but silent while the gate is unresolved');
      audio.holdSilent(false);
      assert.ok(lastGain() > 0, 'releasing the hold ramps the score in');
    });
  } finally {
    audio.dispose();
  }
});

test('controller: the reverb tail is the versioned recipe decay, fixed at graph build', async () => {
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  const recipe = buildRecipe(FIXTURE_B);
  try {
    await withFakeBrowser(fake, async () => {
      audio.updateRecipe(recipe);
      audio.startFromGesture();
      await settle();
      const reverb = fake.instances.find((instance) => instance.name === 'Reverb');
      assert.equal(reverb.options.decay, recipe.sound.reverb.decaySec, 'the controller uses sound.reverb.decaySec');
    });
  } finally {
    audio.dispose();
  }
});

test('controller: the storm swell follows the shared visual clock (replay from a nonzero snapshot_t)', async () => {
  const fake = makeFakeTone();
  const recipe = buildRecipe({ ...FIXTURE_A, weather_code: 95 });
  assert.equal(recipe.rareTraits.thunderstorm, true);
  assert.equal(recipe.sound.rareEffects.thunderstorm.enabled, true);
  let timeline = 1.0; // a replay starting at snapshot_t = 1 s sits inside the 0.2–2.0 s swell
  const audio = createVinylBarAudio({ getTimelineSeconds: () => timeline });
  try {
    await withFakeBrowser(fake, async () => {
      audio.updateRecipe(recipe);
      audio.startFromGesture();
      await settle();
      assert.equal(audio.getState(), 'running');
      await waitMs(140); // the rumble tick runs every 50 ms
      assert.ok(audio.getRumbleLevel() > 0.2, `swell expected at t=1.0, got ${audio.getRumbleLevel()}`);
      timeline = 5.0; // the same score, visual clock outside the swell window
      await waitMs(200);
      assert.ok(audio.getRumbleLevel() < 0.01, `no swell expected at t=5.0, got ${audio.getRumbleLevel()}`);
    });
  } finally {
    audio.dispose();
  }
});

test('night: pitch and tempo multipliers follow the design-spec §2 brightness curve; midnight sub is a fifth', () => {
  // Hour 13 (brightness 1.0) carries no night change; hour 21 (brightness 0.18) is full night.
  assert.deepEqual(nightScore(1.0), { night: 0, pitchMultiplier: 1, tempoMultiplier: 1 });
  const deep = nightScore(0.18);
  assert.equal(deep.night, 1);
  assert.ok(Math.abs(deep.pitchMultiplier - 2 / 3) < 0.001, `pitch ${deep.pitchMultiplier}`);
  assert.equal(deep.tempoMultiplier, 1.3);
  // Dusk sits between the two and never overshoots.
  const dusk = nightScore(0.52);
  assert.ok(dusk.night > 0 && dusk.night < 1);
  assert.ok(dusk.pitchMultiplier > deep.pitchMultiplier && dusk.pitchMultiplier < 1);
  assert.ok(dusk.tempoMultiplier > 1 && dusk.tempoMultiplier < 1.3);

  const noon = buildRecipe({ ...FIXTURE_B, time_of_day: 13 });
  assert.deepEqual(noon.sound.night, { night: 0, pitchMultiplier: 1, tempoMultiplier: 1 });
  const nightRecipe = buildRecipe({ ...FIXTURE_B, time_of_day: 21 });
  assert.equal(nightRecipe.sound.night.night, 1);
  assert.ok(Math.abs(nightRecipe.sound.night.pitchMultiplier - 2 / 3) < 0.001, 'night lowers the pitch to 2/3');
  assert.equal(nightRecipe.sound.night.tempoMultiplier, 1.3, 'night stretches the beat by 1.3×');
  // The recipe's tempoBpm is already the slowed BPM: multiplying back returns the lane roll.
  const lane = LANES[nightRecipe.sound.laneIndex];
  const baseTempo = nightRecipe.sound.tempoBpm * nightRecipe.sound.night.tempoMultiplier;
  assert.ok(baseTempo >= lane.bpm[0] - 0.06 && baseTempo <= lane.bpm[1] + 0.06, 'base tempo stays in the lane range');

  // Local midnight adds a quiet deep fifth under the score (design-spec §3), not an octave.
  const midnight = buildRecipe({ ...FIXTURE_B, time_of_day: 0 });
  assert.equal(midnight.rareTraits.local_midnight, true);
  assert.equal(midnight.sound.rareEffects.local_midnight.enabled, true);
  assert.equal(midnight.sound.rareEffects.local_midnight.subBass.semitones, -7);
  assert.equal(midnight.sound.rareEffects.local_midnight.subBass.gainDb, -10);

  // The explanation rows describe what the code computes: night pitch/tempo on the time row and
  // the device as a sound-only input.
  const timeRow = buildRecipe(FIXTURE_B).explanations.find((row) => row.key === 'time_of_day');
  assert.match(timeRow.effectText, /Night lowers the pitch toward two thirds and slows the tempo/);
  assert.match(timeRow.effectText, /weight 1\.4/);
  const deviceRow = buildRecipe(FIXTURE_B).explanations.find((row) => row.key === 'device_type');
  assert.match(deviceRow.effectText, /does not change the picture/);
});

test('explanations: dwell text is relative to the reveal and rounded factors are not printed as an equation', () => {
  const dry = buildRecipe({ ...FIXTURE_B, message: 'slow light over water' });
  assert.equal(dry.sound.dwell.drumsOn, false, 'city pop waits for the dwell threshold');
  assert.match(dry.soundExplanation.dwellText, /Drums come in 20 s after the reveal\./);
  assert.equal(/on the page/.test(dry.soundExplanation.dwellText), false, 'the dwell clock starts at the reveal');
  const stayed = buildRecipe({ ...FIXTURE_B, message: 'slow light over water', dwell_sec: 26 });
  assert.match(stayed.soundExplanation.dwellText, /Drums came in 20 s after the reveal \(posted 26 s after the reveal\)/);
  for (const entry of dry.soundExplanation.contributions) {
    assert.equal(/×| = /.test(entry.text), false, `rounded factors must not look like an exact equation: ${entry.text}`);
    assert.match(entry.text, /weight \d/);
    assert.match(entry.text, /hashed value \d/);
    assert.match(entry.text, /score \d/);
  }
  assert.match(dry.soundExplanation.effectText, /rounded separately/);
});

// ---------- 10. the inline pre-hydration first gesture (src/lib/first-gesture.js) ----------

/** A minimal window/document pair for the inline bootstrap: only what it is allowed to touch. */
function makeBootstrapEnv(options = {}) {
  const listeners = new Map();
  const contexts = [];
  class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.resumes = 0;
      contexts.push(this);
    }
    resume() {
      this.resumes += 1;
      this.state = 'running';
      return Promise.resolve();
    }
  }
  const window = options.noAudioContext ? {} : { AudioContext: FakeAudioContext };
  if (options.webkitOnly) {
    window.webkitAudioContext = FakeAudioContext;
    delete window.AudioContext;
  }
  const document = {
    addEventListener(type, fn, listenerOptions) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, listenerOptions });
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter((entry) => entry.fn !== fn));
    },
  };
  return { window, document, contexts, listeners };
}

function fireGesture(env, type, event) {
  for (const entry of [...(env.listeners.get(type) || [])]) entry.fn(event);
}

test('first gesture: the inline bootstrap records one trusted gesture and unlocks a context inside it', () => {
  const env = makeBootstrapEnv();
  const early = installFirstGesture(env.window, env.document);
  assert.equal(early, env.window[FIRST_GESTURE_KEY], 'the record lives at the documented global');
  assert.deepEqual(
    [...env.listeners.keys()].sort(),
    ['keydown', 'pointerdown', 'touchend'],
    'the bootstrap listens for the real gesture events',
  );
  for (const [type, entries] of env.listeners) {
    assert.deepEqual(entries[0].listenerOptions, { capture: true, passive: true }, `${type} is passive capture`);
  }
  // No gesture yet: no context, nothing recorded.
  assert.equal(env.contexts.length, 0, 'a page with no gesture creates no AudioContext');
  assert.equal(early.at, 0);

  // A script-dispatched event is not activation and must not be recorded.
  fireGesture(env, 'pointerdown', { type: 'pointerdown', isTrusted: false });
  assert.equal(early.at, 0, 'an untrusted event is ignored');
  assert.equal(env.contexts.length, 0);

  // The first trusted gesture: recorded, and the context is created + resumed inside the event.
  fireGesture(env, 'keydown', { type: 'keydown', isTrusted: true });
  assert.ok(early.at > 0, 'the gesture has a timestamp');
  assert.equal(early.kind, 'keydown');
  assert.equal(env.contexts.length, 1, 'exactly one AudioContext');
  assert.equal(env.contexts[0].resumes, 1, 'resume() ran inside the gesture');
  assert.equal(early.context, env.contexts[0]);
  assert.equal(early.error, '');

  // A later gesture keeps the first record and does not build a second context.
  fireGesture(env, 'pointerdown', { type: 'pointerdown', isTrusted: true });
  assert.equal(early.kind, 'keydown', 'the first gesture stays the recorded activation');
  assert.equal(env.contexts.length, 1);

  // The controller's `take()` releases the bootstrap and returns the record.
  const recordedAt = early.at;
  const record = early.take();
  assert.deepEqual(
    { kind: record.kind, at: record.at, context: record.context },
    { kind: 'keydown', at: recordedAt, context: env.contexts[0] },
  );
  for (const entries of env.listeners.values()) assert.equal(entries.length, 0, 'take() unbinds every listener');
  // Single-shot: the record is consumed, so a later page view in the same document cannot adopt
  // this gesture again and start the score without one of its own.
  assert.equal(early.take(), null, 'a consumed record is not handed out twice');
  assert.equal(early.at, 0);
  assert.equal(early.context, null);
  // Installing again on the same window is a no-op (one bootstrap per document).
  assert.equal(installFirstGesture(env.window, env.document), early);
});

test('first gesture: without a trusted gesture take() releases the bootstrap and returns nothing', () => {
  const env = makeBootstrapEnv();
  const early = installFirstGesture(env.window, env.document);
  assert.equal(early.take(), null);
  assert.equal(early.taken, true);
  for (const entries of env.listeners.values()) assert.equal(entries.length, 0);
  assert.equal(env.contexts.length, 0);
});

test('first gesture: a browser that refuses an AudioContext still records the intent', () => {
  const none = makeBootstrapEnv({ noAudioContext: true });
  const earlyNone = installFirstGesture(none.window, none.document);
  fireGesture(none, 'keydown', { type: 'keydown', isTrusted: true });
  assert.ok(earlyNone.at > 0, 'the gesture is still recorded');
  assert.equal(earlyNone.context, null);
  assert.match(earlyNone.error, /no AudioContext/);
  assert.equal(earlyNone.take().context, null);

  const webkit = makeBootstrapEnv({ webkitOnly: true });
  const earlyWebkit = installFirstGesture(webkit.window, webkit.document);
  fireGesture(webkit, 'touchend', { type: 'touchend', isTrusted: true });
  assert.equal(webkit.contexts.length, 1, 'the prefixed constructor is used when it is all there is');
  assert.equal(earlyWebkit.context, webkit.contexts[0]);
});

test('first gesture: the inline script is self-contained ES5 with no request of its own', () => {
  const script = firstGestureBootstrapScript();
  assert.match(script, /^\(function [\w$]+\(/, 'the script is the function invoked with its two arguments');
  assert.ok(script.endsWith(')(window, document);'));
  assert.equal(/=>|\bawait\b|\bimport\b|\brequire\(/.test(script), false, 'no syntax that needs a helper or a module');
  assert.equal(/https?:|fetch\(|XMLHttpRequest|src=/.test(script), false, 'the inline script fetches nothing');
  // The body is the same bytes the built page inlines: executing the string installs the record.
  const env = makeBootstrapEnv();
  env.contexts.length = 0;
  new Function('window', 'document', script)(env.window, env.document);
  assert.equal(env.window[FIRST_GESTURE_KEY].at, 0, 'nothing happens until a gesture');
  fireGesture(env, 'pointerdown', { type: 'pointerdown', isTrusted: true });
  assert.ok(env.window[FIRST_GESTURE_KEY].at > 0);
  assert.equal(env.contexts.length, 1);
});

test('controller: a gesture recorded before hydration starts the score with no second gesture', async () => {
  const env = makeBootstrapEnv();
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  const recipe = buildRecipe(FIXTURE_B);
  try {
    // The SSR page: the bootstrap ships in the HTML and the visitor's first key lands before any
    // client code (or Tone) exists.
    const early = installFirstGesture(env.window, env.document);
    fireGesture(env, 'keydown', { type: 'keydown', isTrusted: true });
    assert.equal(env.contexts[0].state, 'running');

    await withFakeBrowser(fake, async () => {
      fake.window[FIRST_GESTURE_KEY] = early;
      delete fake.window.Tone; // hydration lands while the Tone bundle is still loading
      audio.updateRecipe(recipe);
      audio.attachGestureUnlock();
      assert.equal(audio.getState(), 'waiting', 'the pre-hydration gesture is the activation');
      assert.equal(audio.hasPendingIntent(), true);
      assert.equal(fake.startCalls, 0);
      assert.equal(early.taken, true, 'the controller released the bootstrap');
      for (const entries of env.listeners.values()) assert.equal(entries.length, 0);

      fake.window.Tone = fake.Tone;
      audio.notifyToneReady();
      await settle();
      assert.equal(audio.getState(), 'running');
      assert.equal(fake.startCalls, 1, 'one start, and no second gesture was needed');
      assert.equal(fake.setContexts.length, 1, 'Tone was pointed at the gesture-unlocked context');
      assert.equal(fake.setContexts[0].context, env.contexts[0]);
      const activation = audio.getActivation();
      assert.equal(activation.early, true);
      assert.equal(activation.kind, 'keydown');
      assert.ok(activation.at > 0);
      assert.equal(activation.contextAdopted, true);
      assert.equal(activation.contextState, 'running');
      assert.equal(audio.getLane(), recipe.sound.lane);
      assert.equal(fake.listeners.keydown.length, 0, 'gesture listeners are released once running');
    });
  } finally {
    audio.dispose();
  }
});

test('controller: with no pre-hydration gesture nothing starts until a real one, and Tone keeps its own context', async () => {
  const env = makeBootstrapEnv();
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  try {
    const early = installFirstGesture(env.window, env.document);
    await withFakeBrowser(fake, async () => {
      fake.window[FIRST_GESTURE_KEY] = early;
      audio.updateRecipe(buildRecipe(FIXTURE_B));
      audio.attachGestureUnlock();
      assert.equal(audio.getState(), 'idle');
      assert.equal(fake.startCalls, 0);
      assert.equal(env.contexts.length, 0, 'no gesture, no AudioContext');
      assert.equal(audio.getActivation().early, false);
      assert.equal(early.taken, true, 'the bootstrap is released even with no gesture yet');
      for (const entries of env.listeners.values()) assert.equal(entries.length, 0);
      // The page's own listeners own the next gesture.
      fake.listeners.keydown[0](trustedKeydown());
      await settle();
      assert.equal(audio.getState(), 'running');
      assert.equal(fake.setContexts.length, 0, 'there was no pre-hydration context to adopt');
      assert.equal(audio.getActivation().contextAdopted, false);
    });
  } finally {
    audio.dispose();
  }
});

test('controller: a pre-hydration gesture with no context to adopt still starts the score once Tone arrives', async () => {
  const env = makeBootstrapEnv({ noAudioContext: true });
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  try {
    const early = installFirstGesture(env.window, env.document);
    fireGesture(env, 'pointerdown', { type: 'pointerdown', isTrusted: true });
    await withFakeBrowser(fake, async () => {
      fake.window[FIRST_GESTURE_KEY] = early;
      delete fake.window.Tone;
      audio.updateRecipe(buildRecipe(FIXTURE_B));
      audio.attachGestureUnlock();
      assert.equal(audio.getState(), 'waiting');
      assert.equal(audio.hasPendingIntent(), true);
      fake.window.Tone = fake.Tone;
      audio.notifyToneReady();
      await settle();
      assert.equal(audio.getState(), 'running', 'the remembered intent alone is enough when the browser allows it');
      assert.equal(fake.startCalls, 1);
      assert.equal(fake.setContexts.length, 0, 'nothing to adopt: Tone builds in its own context');
      assert.equal(audio.getActivation().early, true);
      assert.equal(audio.getActivation().contextAdopted, false);
    });
  } finally {
    audio.dispose();
  }
});

test('controller: a later page view in the same document cannot re-adopt the first view’s gesture', async () => {
  const env = makeBootstrapEnv();
  const fake = makeFakeTone();
  const first = createVinylBarAudio();
  const second = createVinylBarAudio();
  try {
    const early = installFirstGesture(env.window, env.document);
    fireGesture(env, 'keydown', { type: 'keydown', isTrusted: true });
    await withFakeBrowser(fake, async () => {
      fake.window[FIRST_GESTURE_KEY] = early;
      first.updateRecipe(buildRecipe(FIXTURE_B));
      first.attachGestureUnlock();
      await settle();
      assert.equal(first.getState(), 'running');
      first.dispose();
      // Client-side navigation back to `/`: a new controller in the same document.
      second.updateRecipe(buildRecipe(FIXTURE_B));
      second.attachGestureUnlock();
      assert.equal(second.getState(), 'idle', 'the first view’s gesture is spent: this view needs its own');
      assert.equal(second.getActivation().early, false);
      assert.equal(fake.startCalls, 1, 'no second start without a second gesture');
      // One real gesture now starts it through the controller's own listeners.
      fake.listeners.keydown[0](trustedKeydown());
      await settle();
      assert.equal(second.getState(), 'running');
      assert.equal(fake.startCalls, 2);
    });
  } finally {
    first.dispose();
    second.dispose();
  }
});

// ---------- 11. the published browser diagnostics handle (read-only facade) ----------

/**
 * Everything a controller exposes that starts, gates, mutes, re-feeds or disposes the score. The
 * browser handle (`window.__MOMENT_AUDIO__`) must never carry any of these: they are the app's
 * own paths (a trusted gesture, the replay's snapshot gate, the mute preference, the recipe).
 */
const CONTROLLER_MUTATORS = [
  'attachGestureUnlock',
  'startFromGesture',
  'notifyToneReady',
  'holdSilent',
  'updateRecipe',
  'setMuted',
  'setDrumsOn',
  'freezeDrums',
  'resetDrumsGate',
  'dispose',
];

const VINYL_BAR_HANDLE_GETTERS = [
  'getActivation',
  'getDrumsOn',
  'getLane',
  'getLevel',
  'getRumbleLevel',
  'getState',
  'hasPendingIntent',
];

test('diagnostics: the published handle is a frozen getter-only facade, never the controller', async () => {
  const fake = makeFakeTone();
  const audio = createVinylBarAudio();
  const scope = {};
  try {
    await withFakeBrowser(fake, async () => {
      const release = publishAudioDiagnostics(audio, scope);
      const handle = scope[DIAGNOSTICS_GLOBAL];
      assert.ok(handle, 'the handle is published on the agreed global');
      assert.notEqual(handle, audio, 'the controller itself is never published');
      assert.equal(Object.isFrozen(handle), true, 'the handle cannot be extended or overwritten');
      assert.deepEqual(Object.keys(handle).sort(), VINYL_BAR_HANDLE_GETTERS);
      assert.deepEqual([...DIAGNOSTIC_GETTERS].sort(), VINYL_BAR_HANDLE_GETTERS);
      for (const name of CONTROLLER_MUTATORS) {
        assert.equal(name in handle, false, `the handle must not expose ${name}()`);
        assert.equal(handle[name], undefined, `${name} must not be reachable from the handle`);
      }
      assert.equal('mute' in handle || 'setMute' in handle || 'isMuted' in handle, false);
      assert.equal(Object.values(handle).includes(audio), false, 'no property is the controller');
      assert.equal(
        Object.keys(handle).every((key) => typeof handle[key] === 'function'),
        true,
        'every property is one of the observational getters',
      );

      // Observing changes nothing: the getters read the controller without touching it.
      audio.updateRecipe(buildRecipe(FIXTURE_B));
      assert.equal(handle.getState(), 'idle');
      assert.equal(handle.hasPendingIntent(), false);
      assert.equal(handle.getLevel(), 0);
      assert.equal(handle.getDrumsOn(), false);
      assert.equal(handle.getActivation().early, false);
      assert.equal(fake.startCalls, 0, 'reading the handle never starts the score');

      // The app's own path still starts it: the handle only mirrors the controller.
      audio.attachGestureUnlock();
      fireControllerGesture(fake, 'keydown', trustedKeydown());
      await settle();
      assert.equal(handle.getState(), 'running');
      assert.equal(handle.hasPendingIntent(), false);
      assert.equal(handle.getLane(), buildRecipe(FIXTURE_B).sound.lane);
      assert.equal(fake.startCalls, 1);

      release();
      assert.equal(DIAGNOSTICS_GLOBAL in scope, false, 'release removes the handle');
      release();
      assert.equal(DIAGNOSTICS_GLOBAL in scope, false, 'release is idempotent');
    });
  } finally {
    audio.dispose();
  }
});

test('diagnostics: the cathedral (v1.0.0) handle carries only the getters that score implements', () => {
  const audio = createCathedralAudio();
  const scope = {};
  publishAudioDiagnostics(audio, scope);
  const handle = scope[DIAGNOSTICS_GLOBAL];
  assert.deepEqual(Object.keys(handle).sort(), ['getLevel', 'getState']);
  for (const name of CONTROLLER_MUTATORS) {
    assert.equal(name in handle, false, `the cathedral handle must not expose ${name}()`);
  }
  assert.equal(handle.getLane, undefined, 'no vinyl-bar getter is invented for the cathedral score');
  assert.equal(handle.getDrumsOn, undefined);
  assert.equal(handle.getActivation, undefined);
  assert.equal(handle.getState(), 'idle');
  audio.dispose();
  assert.equal(handle.getState(), 'disposed', 'the getter still reads the controller it closes over');

  // No window (server render, a plain Node import): publication is a silent no-op, not a throw.
  const missing = createAudioDiagnostics(audio);
  assert.equal(Object.isFrozen(missing), true);
  assert.doesNotThrow(() => publishAudioDiagnostics(audio)());
});

test('diagnostics: releasing one player never clears a different player’s handle', () => {
  const home = createVinylBarAudio();
  const replay = createCathedralAudio();
  const scope = {};
  const releaseHome = publishAudioDiagnostics(home, scope);
  const homeHandle = scope[DIAGNOSTICS_GLOBAL];
  const releaseReplay = publishAudioDiagnostics(replay, scope);
  const replayHandle = scope[DIAGNOSTICS_GLOBAL];
  assert.notEqual(homeHandle, replayHandle, 'each publication is its own frozen handle');

  // The homepage player unmounts (or is disposed) while the replay's handle is the published one.
  releaseHome();
  assert.equal(scope[DIAGNOSTICS_GLOBAL], replayHandle, 'a stale release must leave the active handle alone');
  assert.equal(scope[DIAGNOSTICS_GLOBAL].getState(), 'idle', 'the surviving handle is the replay’s');

  // The replay releases its own handle; the stale release stays a no-op afterwards.
  releaseReplay();
  assert.equal(DIAGNOSTICS_GLOBAL in scope, false);
  releaseReplay();
  releaseHome();
  assert.equal(DIAGNOSTICS_GLOBAL in scope, false, 'a stale release never deletes a newer handle');
  home.dispose();
  replay.dispose();
});

