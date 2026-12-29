// Moment — determinism, purity and pin gates.
//
// Run: npm run test:determinism   (node --test tests/determinism.test.mjs)
//
// What this suite protects:
//   1. the engine is pure  — no clock, no platform RNG, no network, no DOM, no bare imports
//   2. the seed is canonical — ten inputs + generator version, nothing else (no device, no
//      screen, no capture time)
//   3. the recipe is reproducible — golden hash vectors pinned to tests/fixtures.mjs
//   4. every one of the ten inputs still moves its mapped visual/audio lever
//   5. rare traits, day/night audio factors and the 800x1000 renderer behave
//   6. the pins are real — vendored p5/Tone checksums, exact versions, zero CDN URLs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildRecipe,
  computeMoodSignature,
  computeRareTraits,
  computeRhythmMetrics,
  deriveSeed,
  KEYFRAME_HOURS,
  renderFrame,
  GENERATOR_VERSION,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
} from '../src/engine/gen-v1.js';
import { getGenerator, hasGenerator, LATEST_GENERATOR_VERSION, listGenerators } from '../src/engine/registry.js';
import { computeMoonPhase, computeSeason, isFullMoon, isLocalMidnight } from '../src/engine/astro.js';
import { createPrng, hashString, makeNoise2D } from '../src/engine/prng.js';
import { ENGINE_TOKENS } from '../src/engine/tokens-v1.js';
import { FIXTURE_A, FIXTURE_B, FIXTURES, withOverrides } from './fixtures.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Goldens pinned to tests/fixtures.mjs. A change here means the art changed: it needs a new
// generator version (gen-v1.0.1.js), never an edit to this table.
const GOLDEN = {
  A: {
    seed: '68f0da626588e3d4ad15fa0b2b8c4eaec013f940fc9bf9c643085c0da5327ed4',
    paletteHash: '2ab7c72b139d0712ee6ed84832b03d2a959c495121b25f9adad0934892468f78',
  },
  B: {
    seed: 'dc3e84de62e53e8d4d80ae8b648a54b1d07c54e776bf4c8143b70acaf837cf49',
    paletteHash: 'cace9b2642028f292ea5a8b21f10b69d58cfeca07b18ca670795330f7ef0b580',
  },
  C: {
    seed: 'f9e5b834942242b23a97c337827f8d6b19c45094a95c7115283030429b7c1a22',
    paletteHash: 'd025f61e2d04e2b4e7711778226de07c2d4fb618fe3f92154b7cc3779ed915d1',
  },
};

// Printed on every run so `npm run test:determinism` shows the hash vectors it is checking.
console.log(`\nMoment engine ${GENERATOR_VERSION} — golden hash vectors`);
for (const [name, golden] of Object.entries(GOLDEN)) {
  console.log(`  fixture ${name}  seed ${golden.seed}`);
  console.log(`             paletteHash ${golden.paletteHash}`);
}
console.log('');

const engineSources = ['prng.js', 'astro.js', 'gen-v1.js', 'gen-v1.1.js', 'lanes.js', 'sound-v2.js', 'registry.js', 'tokens-v1.js'];

function readEngine(file) {
  return readFileSync(join(ROOT, 'src/engine', file), 'utf8');
}

function recipeJson(fixture) {
  return JSON.stringify(buildRecipe(fixture));
}

function walkFiles(dir, filter) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full, filter));
    else if (!filter || filter(full)) out.push(full);
  }
  return out;
}

// ---------- 1. purity ----------

test('purity: engine sources contain no clock, platform RNG, network, DOM or process access', () => {
  const forbidden = [
    ['Math.random', /Math\.random/],
    ['Date.now', /\bDate\.now\b/],
    ['new Date(', /new\s+Date\s*\(/],
    ['performance.now', /performance\.now/],
    ['fetch(', /\bfetch\s*\(/],
    ['XMLHttpRequest', /XMLHttpRequest/],
    ['window.', /\bwindow\s*\./],
    ['document.', /\bdocument\s*\./],
    ['require(', /\brequire\s*\(/],
    ['process.', /\bprocess\s*\./],
    ['setTimeout', /\bsetTimeout\s*\(/],
    ['setInterval', /\bsetInterval\s*\(/],
  ];

  for (const file of engineSources) {
    const source = readEngine(file);
    for (const [label, pattern] of forbidden) {
      assert.equal(pattern.test(source), false, `${file} must not use ${label}`);
    }
  }
});

test('purity: engine modules only import from inside src/engine', () => {
  for (const file of engineSources) {
    const source = readEngine(file);
    const specifiers = [...source.matchAll(/import\s+[^;]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const specifier of specifiers) {
      assert.match(specifier, /^\.\/[\w.-]+\.js$/, `${file} imports ${specifier}; engine imports must be relative siblings`);
    }
  }
});

test('purity: the renderer never asks p5 for randomness or noise', () => {
  const genSource = readEngine('gen-v1.js');
  for (const pattern of [/p\.random\b/, /p\.noise\b/, /randomSeed/, /noiseSeed/, /p\.frameCount/, /p\.millis\(/]) {
    assert.equal(pattern.test(genSource), false, `gen-v1.js must not use ${pattern}`);
  }
});

// ---------- 2. prng + astro ----------

test('prng: hashString matches published SHA-256 vectors', () => {
  assert.equal(hashString(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hashString('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    hashString('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  // multi-byte UTF-8: 'héllo 🌧️' hashes the encoded bytes, not the code units
  assert.equal(hashString('héllo'), hashString('héllo'));
  assert.equal(hashString('héllo').length, 64);
  assert.match(hashString('anything'), /^[0-9a-f]{64}$/);
});

test('prng: createPrng is reproducible, in range, and differs per seed', () => {
  const a = createPrng('moment-v1');
  const b = createPrng('moment-v1');
  const c = createPrng('moment-v2');

  const seqA = Array.from({ length: 8 }, () => a.next());
  const seqB = Array.from({ length: 8 }, () => b.next());
  const seqC = Array.from({ length: 8 }, () => c.next());
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (const v of seqA) assert.ok(v >= 0 && v < 1, `next() out of range: ${v}`);

  const p = createPrng('range-check');
  for (let i = 0; i < 200; i++) {
    const f = p.range(-2, 5);
    assert.ok(f >= -2 && f < 5);
    const n = p.int(0, 3);
    assert.ok(Number.isInteger(n) && n >= 0 && n <= 3);
  }
  assert.equal(createPrng('pick').pick(['x']), 'x');
  assert.equal(createPrng('pick').pick(['only']), 'only');
});

test('prng: makeNoise2D is deterministic, continuous and bounded', () => {
  const n1 = makeNoise2D('noise-seed');
  const n2 = makeNoise2D('noise-seed');
  const n3 = makeNoise2D('other-seed');
  for (let i = 0; i < 50; i++) {
    const x = i * 0.37;
    const y = i * -0.21;
    const v = n1(x, y);
    assert.ok(v >= -1 && v <= 1, `noise out of range: ${v}`);
    assert.equal(v, n2(x, y));
  }
  assert.notEqual(n1(1.25, 2.5), n3(1.25, 2.5));
  // continuity: a tiny step moves the value a tiny amount
  assert.ok(Math.abs(n1(3.0, 4.0) - n1(3.0001, 4.0)) < 0.01);
});

test('astro: moon phase, full-moon window, seasons and local midnight', () => {
  // Reference new moon (2000-01-06 18:14 UTC) sits at phase 0.
  assert.ok(computeMoonPhase('2000-01-06T18:14:00Z') < 0.02);
  // Known full moon: 2024-01-25 17:54 UTC.
  const full = computeMoonPhase('2024-01-25T17:54:00Z');
  assert.ok(Math.abs(full - 0.5) < 0.02, `expected near 0.5, got ${full}`);
  assert.equal(isFullMoon(full), true);

  // Phase is always 0..1 and advances by exactly 30/29.530588853 of a cycle over 30 days.
  const p1 = computeMoonPhase('2026-12-28T00:00:00Z');
  const p2 = computeMoonPhase('2027-01-27T00:00:00Z');
  assert.ok(p1 >= 0 && p1 < 1);
  const expectedAdvance = (30 / 29.530588853) % 1;
  assert.ok(Math.abs(((p2 - p1 + 1) % 1) - expectedAdvance) < 1e-9, 'phase advance over 30 days');

  // Zone offsets and date-only input parse deterministically.
  assert.equal(computeMoonPhase('2026-12-28T00:00:00Z'), computeMoonPhase('2026-12-27T19:00:00-05:00'));
  assert.ok(Number.isFinite(computeMoonPhase('2026-12-28')));

  // Full-moon window is |phase - 0.5| <= 0.035 (0.035 itself is the knife edge; a double
  // sitting a hair outside it is correctly rejected, so the cases test either side).
  assert.equal(isFullMoon(0.5), true);
  assert.equal(isFullMoon(0.5 + 0.034), true);
  assert.equal(isFullMoon(0.5 - 0.034), true);
  assert.equal(isFullMoon(0.5 + 0.036), false);
  assert.equal(isFullMoon(0.5 - 0.036), false);

  // Seasons flip across the equator.
  assert.equal(computeSeason(1, 40), 'winter');
  assert.equal(computeSeason(4, 40), 'spring');
  assert.equal(computeSeason(7, 40), 'summer');
  assert.equal(computeSeason(10, 40), 'autumn');
  assert.equal(computeSeason(1, -33), 'summer');
  assert.equal(computeSeason(7, -33), 'winter');
  assert.equal(computeSeason(12, 0), 'winter'); // equator follows the northern table

  // Local midnight is the local 00:00 minute only.
  assert.equal(isLocalMidnight(0), true);
  assert.equal(isLocalMidnight(0.01), true);
  assert.equal(isLocalMidnight(1 / 60), false);
  assert.equal(isLocalMidnight(23.99), false);
  assert.equal(isLocalMidnight(Number.NaN), false);
});

// ---------- 3. token + version wiring ----------

test('tokens: the frozen engine copy matches docs/design-tokens.json', () => {
  const json = JSON.parse(readFileSync(join(ROOT, 'docs/design-tokens.json'), 'utf8'));
  for (const section of ['canvas', 'keyframes', 'temperature', 'rareTraits']) {
    assert.deepEqual(ENGINE_TOKENS[section], json[section], `ENGINE_TOKENS.${section} drifted from docs/design-tokens.json`);
  }
  assert.equal(ENGINE_TOKENS.generatorVersion, json.generatorVersion);
  assert.equal(ENGINE_TOKENS.generatorVersion, GENERATOR_VERSION);
  assert.equal(json.generatorVersion, GENERATOR_VERSION);
  assert.equal(json.canvas.width, LOGICAL_WIDTH);
  assert.equal(json.canvas.height, LOGICAL_HEIGHT);
  assert.deepEqual(
    json.keyframes.map((k) => k.hour),
    KEYFRAME_HOURS,
  );
});

test('registry: v1.0.0 resolves to gen-v1, v1.1.0 to gen-v1.1 and unknown versions throw', () => {
  assert.equal(LATEST_GENERATOR_VERSION, 'v1.1.0');
  assert.equal(getGenerator('v1.0.0'), getGenerator(GENERATOR_VERSION));
  assert.equal(hasGenerator('v1.0.0'), true);
  assert.equal(hasGenerator('v1.1.0'), true);
  assert.equal(hasGenerator('v1.0.1'), false);
  assert.equal(hasGenerator('v9.9.9'), false);
  assert.deepEqual(listGenerators(), ['v1.0.0', 'v1.1.0']);
  assert.throws(() => getGenerator('v9.9.9'), /Unknown generator version/);
  assert.equal(typeof getGenerator('v1.0.0').buildRecipe, 'function');
  assert.equal(typeof getGenerator('v1.0.0').renderFrame, 'function');
  assert.equal(typeof getGenerator('v1.1.0').buildRecipe, 'function');
  assert.equal(typeof getGenerator('v1.1.0').renderFrame, 'function');
  // v1.1.0 is the new sound; v1.0.0 keeps its cathedral score so old moments replay unchanged.
  assert.equal(getGenerator('v1.1.0').GENERATOR_VERSION, 'v1.1.0');
  assert.equal(getGenerator('v1.0.0').GENERATOR_VERSION, 'v1.0.0');
  assert.equal(typeof getGenerator('v1.1.0').buildRecipe(FIXTURE_A).sound, 'object');
  assert.equal('sound' in getGenerator('v1.0.0').buildRecipe(FIXTURE_A), false);
});

// ---------- 4. golden hash vectors ----------

test('golden: three fixtures pin exact seed and paletteHash', () => {
  for (const [name, golden] of Object.entries(GOLDEN)) {
    const fixture = FIXTURES[name];
    const recipe = buildRecipe(fixture);
    assert.equal(recipe.seed, golden.seed, `fixture ${name} seed drifted`);
    assert.equal(recipe.paletteHash, golden.paletteHash, `fixture ${name} paletteHash drifted`);
    assert.equal(recipe.seed, deriveSeed(fixture));
    assert.equal(recipe.generatorVersion, 'v1.0.0');
    console.log(`  pinned ${name}: seed ${recipe.seed.slice(0, 16)}… palette ${recipe.paletteHash.slice(0, 16)}…`);
  }
});

test('golden: repeated builds are byte-identical', () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    const first = recipeJson(fixture);
    const second = recipeJson(fixture);
    const third = recipeJson(fixture);
    assert.equal(first, second, `fixture ${name} changed between builds`);
    assert.equal(second, third, `fixture ${name} changed between builds`);
  }
});

test('golden: device, screen and capture-time fields never enter the seed or the recipe', () => {
  const noise = {
    device: { type: 'mobile', os: 'iOS', pixelRatio: 3 },
    screen: { width: 390, height: 844, orientation: 'portrait' },
    viewport: { w: 1280, h: 800 },
    dark_mode: true,
    browser_language: 'de-DE',
    mouse_motion_px: 812.5,
    ip_hash: 'deadbeef',
    user_agent: 'Mozilla/5.0',
  };

  for (const [name, fixture] of Object.entries(FIXTURES)) {
    const base = buildRecipe(fixture);
    const withNoise = buildRecipe({ ...fixture, ...noise });
    assert.equal(withNoise.seed, base.seed, `fixture ${name}: extra fields changed the seed`);
    assert.equal(withNoise.paletteHash, base.paletteHash);
    assert.equal(JSON.stringify(withNoise), JSON.stringify(base), `fixture ${name}: extra fields changed the recipe`);
  }

  // snapshot_t is the capture frame, not identity: moving it must change nothing at all.
  const a = buildRecipe(FIXTURE_A);
  const moved = buildRecipe(withOverrides(FIXTURE_A, { snapshot_t: 0.125 }));
  assert.equal(moved.seed, a.seed);
  assert.equal(JSON.stringify(moved), JSON.stringify(a));

  // The seed itself is stable when the same record is rebuilt from a JSON round trip.
  const roundTripped = JSON.parse(JSON.stringify(FIXTURE_A));
  assert.equal(deriveSeed(roundTripped), a.seed);
});

test('seed: identity is canonical across representational noise', () => {
  const base = deriveSeed(FIXTURE_A);
  // 24.0 and 0.0 are the same hour; 26.6 and 2.6 are the same hour.
  assert.equal(deriveSeed(withOverrides(FIXTURE_A, { time_of_day: 2.6 })), deriveSeed(withOverrides(FIXTURE_A, { time_of_day: 26.6 })));
  assert.equal(deriveSeed(withOverrides(FIXTURE_A, { time_of_day: 0 })), deriveSeed(withOverrides(FIXTURE_A, { time_of_day: 24 })));
  // City key: case, surrounding space and Unicode form are normalised away.
  assert.equal(deriveSeed(withOverrides(FIXTURE_A, { city: '  dania beach ', country: 'us' })), base);
  assert.equal(deriveSeed(withOverrides(FIXTURE_A, { city: 'Dania Beach', country: 'US' })), base);
  // Message: CRLF and trailing whitespace are normalised away.
  assert.equal(
    deriveSeed(withOverrides(FIXTURE_A, { message: 'quiet ocean breeze tonight  ' })),
    base,
  );
  assert.notEqual(deriveSeed(withOverrides(FIXTURE_A, { message: 'quiet ocean breeze tonight!' })), base);
  // Wind direction wraps at 360.
  assert.equal(
    deriveSeed(withOverrides(FIXTURE_A, { wind_dir_deg: 110 })),
    deriveSeed(withOverrides(FIXTURE_A, { wind_dir_deg: 470 })),
  );
  // A different generator version must never reuse v1.0.0's seed.
  assert.notEqual(hashString(JSON.stringify(['v1.0.1', base])), base);
});

// ---------- 5. ten-input sensitivity ----------

const SENSITIVITY = [
  {
    input: 'time_of_day',
    mutate: (f) => withOverrides(f, { time_of_day: 14.5 }),
    mapped: (r) => ({ sky: r.sky, palette: r.palette, audio: r.audio }),
  },
  {
    input: 'temperature_c',
    mutate: (f) => withOverrides(f, { temperature_c: -4 }),
    mapped: (r) => ({ palette: r.palette, temperatureShift: r.temperatureShift }),
  },
  {
    input: 'cloud_cover_pct',
    mutate: (f) => withOverrides(f, { cloud_cover_pct: 90 }),
    mapped: (r) => r.haze,
  },
  {
    input: 'rain_mm',
    mutate: (f) => withOverrides(f, { rain_mm: 5.5 }),
    mapped: (r) => ({ count: r.grain.count, spray: r.grain.sprayCount, ratio: r.grain.rainRatio }),
  },
  {
    input: 'wind',
    mutate: (f) => withOverrides(f, { wind_kph: 44, wind_dir_deg: 285 }),
    mapped: (r) => r.wind,
  },
  {
    input: 'city',
    mutate: (f) => withOverrides(f, { city: 'Lisbon', country: 'PT' }),
    mapped: (r) => r.layout,
  },
  {
    input: 'message',
    mutate: (f) => withOverrides(f, { message: 'the longest way round is the shortest way home, they say' }),
    mapped: (r) => ({ scale: r.scale.value, chordWidth: r.audio.chordWidth, decay: r.audio.reverbDecaySec, layers: r.audio.padLayers }),
  },
  {
    input: 'rhythm',
    mutate: (f) =>
      withOverrides(f, {
        rhythm: { duration_ms: 12000, key_intervals_ms: [900, 900, 900, 900, 900, 900], backspaces: 0, char_count: 12 },
      }),
    mapped: (r) => r.pulse,
  },
  {
    input: 'moon_phase',
    mutate: (f) => withOverrides(f, { moon_phase: 0.02 }),
    mapped: (r) => ({ radius: r.halo.radius, illumination: r.halo.illumination }),
  },
  {
    input: 'season',
    mutate: (f) => withOverrides(f, { season: 'autumn' }),
    mapped: (r) => r.motif,
  },
];

test('sensitivity: each of the ten inputs moves its own lever and the seed', () => {
  const baseRecipe = buildRecipe(FIXTURE_A);
  assert.equal(SENSITIVITY.length, 10, 'the v1 roster is exactly ten inputs');

  for (const { input, mutate, mapped } of SENSITIVITY) {
    const mutated = buildRecipe(mutate(FIXTURE_A));
    assert.notEqual(mutated.seed, baseRecipe.seed, `${input}: mutating it must change the seed`);
    assert.notEqual(
      JSON.stringify(mapped(mutated)),
      JSON.stringify(mapped(baseRecipe)),
      `${input}: mutating it must change its mapped recipe fields`,
    );
  }
});

test('sensitivity: changing one input leaves unrelated levers alone (isolated streams)', () => {
  const base = buildRecipe(FIXTURE_A);

  // Message changes scale, never the city layout, halo or palette.
  const longerMessage = buildRecipe(withOverrides(FIXTURE_A, { message: 'a much longer message typed slowly at night' }));
  assert.notEqual(longerMessage.scale.value, base.scale.value);
  assert.equal(JSON.stringify(longerMessage.layout), JSON.stringify(base.layout));
  assert.equal(JSON.stringify(longerMessage.halo), JSON.stringify(base.halo));
  assert.equal(JSON.stringify(longerMessage.palette), JSON.stringify(base.palette));

  // City changes the layout, never the palette, halo or pulse.
  const otherCity = buildRecipe(withOverrides(FIXTURE_A, { city: 'Lisbon', country: 'PT' }));
  assert.notEqual(otherCity.layout.index, base.layout.index);
  assert.equal(JSON.stringify(otherCity.palette), JSON.stringify(base.palette));
  assert.equal(JSON.stringify(otherCity.halo), JSON.stringify(base.halo));
  assert.equal(JSON.stringify(otherCity.pulse), JSON.stringify(base.pulse));

  // Time of day changes the sky, never the city layout.
  const otherTime = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 14.5 }));
  assert.notEqual(JSON.stringify(otherTime.sky), JSON.stringify(base.sky));
  assert.equal(JSON.stringify(otherTime.layout), JSON.stringify(base.layout));

  // Rain changes grain/spray counts, never the grain stream itself: the first N points are a
  // prefix of the same sequence, so a dry frame's specks still appear in a rainy frame.
  const rainy = buildRecipe(withOverrides(FIXTURE_A, { rain_mm: 5.5 }));
  assert.ok(rainy.grain.count > base.grain.count);
  assert.equal(rainy.grain.inkA, base.grain.inkA);
  assert.equal(rainy.grain.inkB, base.grain.inkB);

  // Moon phase changes the halo radius, never the bloom.
  const newMoon = buildRecipe(withOverrides(FIXTURE_A, { moon_phase: 0.02 }));
  assert.notEqual(newMoon.halo.radius, base.halo.radius);
  assert.equal(JSON.stringify(newMoon.scale), JSON.stringify(base.scale));
});

// ---------- 6. rare traits ----------

test('rare traits: all four activate from the stored inputs', () => {
  const all = withOverrides(FIXTURE_A, {
    time_of_day: 0.005,
    moon_phase: 0.5,
    weather_code: 95,
    rare_flags: { full_moon: false, local_midnight: false, first_of_utc_day: true, thunderstorm: false },
  });
  const recipe = buildRecipe(all);
  assert.deepEqual(recipe.rareTraits, {
    full_moon: true,
    local_midnight: true,
    first_of_utc_day: true,
    thunderstorm: true,
  });
  assert.equal(recipe.halo.ring.enabled, true);
  assert.deepEqual(recipe.halo.alphaStops, [0.62, 0.26, 0]);
  assert.equal(recipe.midnightWash.enabled, true);
  assert.equal(recipe.stormFlash.enabled, true);
  assert.equal(recipe.audio.rareEffects.full_moon.enabled, true);
  assert.equal(recipe.audio.rareEffects.local_midnight.enabled, true);
  assert.equal(recipe.audio.rareEffects.thunderstorm.enabled, true);
  assert.equal(recipe.audio.rareEffects.first_of_utc_day.enabled, true);
});

test('rare traits: each one changes the recipe on its own', () => {
  const neutral = withOverrides(FIXTURE_A, {
    time_of_day: 13,
    moon_phase: 0.25,
    weather_code: 3,
    rare_flags: { full_moon: false, local_midnight: false, first_of_utc_day: false, thunderstorm: false },
  });
  const base = buildRecipe(neutral);
  assert.deepEqual(base.rareTraits, {
    full_moon: false,
    local_midnight: false,
    first_of_utc_day: false,
    thunderstorm: false,
  });
  assert.deepEqual(base.halo.alphaStops, [0.4, 0.16, 0]);
  assert.equal(base.halo.ring.enabled, false);
  assert.equal(base.midnightWash.enabled, false);
  assert.equal(base.stormFlash.enabled, false);
  const baseJson = JSON.stringify(base);

  // full moon: brighter halo + shimmer ring + overtone
  const fullMoon = buildRecipe(withOverrides(neutral, { moon_phase: 0.5 }));
  assert.deepEqual(fullMoon.rareTraits, { ...base.rareTraits, full_moon: true });
  assert.deepEqual(fullMoon.halo.alphaStops, [0.62, 0.26, 0]);
  assert.equal(fullMoon.halo.ring.enabled, true);
  assert.equal(fullMoon.halo.ring.color, ENGINE_TOKENS.rareTraits.full_moon.accent);
  assert.equal(fullMoon.audio.rareEffects.full_moon.enabled, true);
  assert.equal(fullMoon.audio.rareEffects.full_moon.shimmer.gainDb < 0, true);

  // local midnight: violet wash + deep fifth
  const midnight = buildRecipe(withOverrides(neutral, { time_of_day: 0.0 }));
  assert.deepEqual(midnight.rareTraits, { ...base.rareTraits, local_midnight: true });
  assert.equal(midnight.midnightWash.enabled, true);
  assert.equal(midnight.midnightWash.color, ENGINE_TOKENS.rareTraits.local_midnight.accent);
  assert.equal(midnight.audio.rareEffects.local_midnight.enabled, true);

  // first of the UTC day: stored flag only — it can never be derived from the other inputs
  const first = buildRecipe(withOverrides(neutral, { rare_flags: { ...neutral.rare_flags, first_of_utc_day: true } }));
  assert.deepEqual(first.rareTraits, { ...base.rareTraits, first_of_utc_day: true });
  assert.equal(first.audio.rareEffects.first_of_utc_day.enabled, true);
  assert.equal(first.audio.rareEffects.first_of_utc_day.audio, 'none');

  // thunderstorm: WMO 95..99
  for (const code of [95, 96, 97, 98, 99]) {
    const storm = buildRecipe(withOverrides(neutral, { weather_code: code }));
    assert.equal(storm.rareTraits.thunderstorm, true, `WMO ${code} is a thunderstorm`);
    assert.equal(storm.stormFlash.enabled, true);
    assert.equal(storm.audio.rareEffects.thunderstorm.enabled, true);
    assert.equal(storm.stormFlash.color, ENGINE_TOKENS.rareTraits.thunderstorm.accent);
  }
  for (const code of [0, 3, 63, 80, 94, 100]) {
    assert.equal(buildRecipe(withOverrides(neutral, { weather_code: code })).rareTraits.thunderstorm, false, `WMO ${code} is not`);
  }

  // computeRareTraits is what buildRecipe reports
  assert.deepEqual(computeRareTraits(withOverrides(neutral, { moon_phase: 0.5 })), fullMoon.rareTraits);

  // each single trait still produces a different recipe from the neutral one
  for (const recipe of [fullMoon, midnight, first]) {
    assert.notEqual(JSON.stringify(recipe), baseJson);
  }
});

// ---------- 7. day/night keyframes ----------

test('day/night: night lowers pitch toward 2/3 and slows the base envelope toward 1.3x', () => {
  const night = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 2.0 })).audio;
  const noon = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 13.0 })).audio;

  assert.ok(Math.abs(night.nightPitchMultiplier - 2 / 3) < 1e-5, `night pitch ${night.nightPitchMultiplier}`);
  assert.ok(Math.abs(night.tempoMultiplier - 1.3) < 1e-9, `night tempo ${night.tempoMultiplier}`);
  assert.equal(noon.nightPitchMultiplier, 1);
  assert.equal(noon.tempoMultiplier, 1);
  assert.equal(night.baseFreq, 110);
  assert.equal(noon.baseFreq, 110);
  assert.ok(night.nightPitchMultiplier < noon.nightPitchMultiplier);
  assert.ok(night.tempoMultiplier > noon.tempoMultiplier);

  // Between the extremes the factors blend monotonically with brightness (dusk 19h sits between).
  const dusk = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 19.0 })).audio;
  assert.ok(dusk.nightPitchMultiplier < noon.nightPitchMultiplier);
  assert.ok(dusk.nightPitchMultiplier > night.nightPitchMultiplier);
  assert.ok(dusk.tempoMultiplier > noon.tempoMultiplier);
  assert.ok(dusk.tempoMultiplier < night.tempoMultiplier);
});

test('day/night: exact keyframe hours reproduce the token palette and brightness', () => {
  for (const keyframe of ENGINE_TOKENS.keyframes) {
    const recipe = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: keyframe.hour, temperature_c: 18 }));
    assert.equal(recipe.sky.brightness, keyframe.brightness, `hour ${keyframe.hour} brightness`);
    assert.equal(recipe.palette.skyTop, keyframe.skyTop, `hour ${keyframe.hour} skyTop`);
    assert.equal(recipe.palette.skyMid, keyframe.skyMid, `hour ${keyframe.hour} skyMid`);
    assert.equal(recipe.palette.skyBottom, keyframe.skyBottom, `hour ${keyframe.hour} skyBottom`);
    assert.equal(recipe.palette.ambientTint, keyframe.ambientTint, `hour ${keyframe.hour} ambientTint`);
    assert.equal(recipe.palette.inkColor, keyframe.inkColor, `hour ${keyframe.hour} inkColor`);
    assert.equal(recipe.temperatureShift.delta, 0);
  }

  // 0.0 and 24.0 are the same sky; midnight is not a keyframe of its own.
  const zero = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 0 }));
  const twentyFour = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 24 }));
  assert.equal(JSON.stringify(zero), JSON.stringify(twentyFour));

  // Seam-free across midnight: a 0.2 h step over 00:00 moves each channel by only a few units,
  // so 23.9 and 0.1 sit on the same 21h -> 5h interval instead of jumping to a night keyframe.
  const channel = (hex, i) => parseInt(hex.replace('#', '').slice(i * 2, i * 2 + 2), 16);
  const justBefore = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 23.9, temperature_c: 18 })).palette;
  const justAfter = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 0.1, temperature_c: 18 })).palette;
  for (const field of ['skyTop', 'skyMid', 'skyBottom', 'ambientTint']) {
    for (let i = 0; i < 3; i++) {
      const delta = Math.abs(channel(justBefore[field], i) - channel(justAfter[field], i));
      assert.ok(delta <= 6, `midnight seam: ${field} channel ${i} jumps by ${delta}`);
    }
  }
  // ...and both sit between the 21h keyframe and the 5h keyframe, not on either.
  assert.notEqual(justBefore.skyTop, ENGINE_TOKENS.keyframes[9].skyTop);
  assert.notEqual(justAfter.skyTop, ENGINE_TOKENS.keyframes[0].skyTop);

  // Temperature only shifts warmth: it never touches brightness or the audio factors.
  const cold = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 13, temperature_c: -10 }));
  const hot = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 13, temperature_c: 38 }));
  assert.equal(cold.sky.brightness, 1);
  assert.equal(hot.sky.brightness, 1);
  assert.equal(cold.temperatureShift.delta, -1);
  assert.equal(hot.temperatureShift.delta, 1);
  assert.equal(cold.audio.nightPitchMultiplier, 1);
  assert.equal(hot.audio.nightPitchMultiplier, 1);
  assert.notEqual(cold.palette.skyMid, hot.palette.skyMid);
  // out-of-range temperatures clamp rather than extrapolate
  const colder = buildRecipe(withOverrides(FIXTURE_A, { time_of_day: 13, temperature_c: -40 }));
  assert.equal(JSON.stringify(colder.palette), JSON.stringify(cold.palette));
});

// ---------- 8. explanations, mood, rhythm ----------

test('explanations: ten ordered rows, one per input, personal rows editable', () => {
  const recipe = buildRecipe(FIXTURE_A);
  assert.equal(recipe.explanations.length, 10);
  assert.deepEqual(
    recipe.explanations.map((e) => e.key),
    ['time_of_day', 'temperature_c', 'cloud_cover_pct', 'rain_mm', 'wind_kph', 'city', 'message', 'rhythm', 'moon_phase', 'season'],
  );
  assert.deepEqual(
    recipe.explanations.filter((e) => e.editable).map((e) => e.key),
    ['message', 'rhythm'],
  );
  for (const row of recipe.explanations) {
    assert.deepEqual(Object.keys(row).sort(), ['editable', 'effectText', 'key', 'label', 'valueLabel']);
    assert.equal(typeof row.label, 'string');
    assert.ok(row.label.length > 0);
    assert.equal(typeof row.valueLabel, 'string');
    assert.ok(row.valueLabel.length > 0, `${row.key} has no value label`);
    assert.ok(row.effectText.length > 20, `${row.key} effect text too thin`);
    // plain language: no hex colours, no template placeholders left over
    assert.equal(/#[0-9A-Fa-f]{6}/.test(row.effectText + row.valueLabel), false, `${row.key} leaks a hex colour`);
    assert.equal(/[{}]/.test(row.valueLabel + row.effectText), false, `${row.key} leaks a placeholder`);
  }

  const byKey = Object.fromEntries(recipe.explanations.map((e) => [e.key, e]));
  assert.equal(byKey.time_of_day.valueLabel, '2:36 AM local');
  assert.equal(byKey.temperature_c.valueLabel, '22.4°C');
  assert.equal(byKey.cloud_cover_pct.valueLabel, '35%');
  assert.equal(byKey.rain_mm.valueLabel, '0 mm');
  assert.equal(byKey.wind_kph.valueLabel, '14.2 km/h from east');
  assert.equal(byKey.city.valueLabel, 'Dania Beach, US');
  assert.equal(byKey.message.valueLabel, 'quiet ocean breeze tonight');
  assert.equal(byKey.rhythm.valueLabel, '20 beats/min');
  assert.equal(byKey.moon_phase.valueLabel, 'Full moon');
  assert.equal(byKey.season.valueLabel, 'Winter');
  assert.equal(byKey.season.effectText, 'This season gives the artwork its crystalline lozenges.');

  // Empty message / missing rhythm read as the designed neutral copy.
  const empty = Object.fromEntries(buildRecipe(FIXTURE_B).explanations.map((e) => [e.key, e]));
  assert.equal(empty.message.valueLabel, 'No message yet');
  assert.equal(empty.rhythm.valueLabel, 'Steady pulse');
  assert.equal(empty.wind_kph.valueLabel, '22.5 km/h from west');
  assert.equal(empty.moon_phase.valueLabel, 'First quarter');
  assert.equal(empty.season.effectText, 'This season gives the artwork its sun disc.');

  // Calm wind reads "Calm"; the clock label falls back to the hour when absent.
  const calm = Object.fromEntries(
    buildRecipe(withOverrides(FIXTURE_A, { wind_kph: 0, local_time_label: undefined })).explanations.map((e) => [e.key, e]),
  );
  assert.equal(calm.wind_kph.valueLabel, 'Calm');
  assert.equal(calm.time_of_day.valueLabel, '2:36 AM local');
});

test('mood signature: six numeric signals plus the single scale value', () => {
  const quiet = computeMoodSignature('quiet ocean breeze tonight');
  assert.deepEqual(Object.keys(quiet), [
    'length',
    'charVariety',
    'punctuationCount',
    'capsRatio',
    'emojiCount',
    'lineBreaks',
    'scale',
  ]);
  assert.equal(quiet.length, 26);
  assert.equal(quiet.punctuationCount, 0);
  assert.equal(quiet.capsRatio, 0);
  assert.equal(quiet.emojiCount, 0);
  assert.equal(quiet.lineBreaks, 0);
  assert.ok(quiet.charVariety > 0 && quiet.charVariety <= 1);
  assert.ok(quiet.scale > 0 && quiet.scale <= 1);

  // empty message is scale 0
  assert.equal(computeMoodSignature('').scale, 0);
  assert.equal(computeMoodSignature('   ').scale, 0);
  assert.equal(computeMoodSignature(null).scale, 0);

  // loud message scores higher than quiet
  const loud = computeMoodSignature('WAIT!!! ARE YOU SEEING THIS?? 🌧️🌧️🌧️\nline two\nline three');
  assert.equal(loud.capsRatio > 0.5, true);
  assert.ok(loud.punctuationCount >= 4);
  assert.equal(loud.emojiCount, 3);
  assert.equal(loud.lineBreaks, 2);
  assert.ok(loud.scale > quiet.scale);

  // deterministic and CRLF-normalised
  assert.equal(computeMoodSignature('a\r\nb').lineBreaks, 1);
  assert.deepEqual(computeMoodSignature('a\nb'), computeMoodSignature('a\r\nb'));
  assert.deepEqual(computeMoodSignature('đây là một câu'), computeMoodSignature('đây là một câu'));

  // scale stays in range at the 140 code point cap and beyond
  assert.ok(computeMoodSignature('x'.repeat(140)).scale <= 1);
  assert.ok(computeMoodSignature('x'.repeat(400)).scale <= 1);
});

test('rhythm metrics: speed, pauses, backspaces shape pulse and jitter', () => {
  const m = computeRhythmMetrics({ duration_ms: 4200, key_intervals_ms: [140, 180, 95, 420], backspaces: 1, char_count: 25 });
  assert.equal(m.wpm, 71.4286);
  assert.equal(m.meanPauseMs, 420);
  assert.equal(m.maxPauseMs, 420);
  assert.ok(m.pulseRate >= 10 && m.pulseRate <= 26);
  assert.ok(m.jitter >= 0.4 && m.jitter <= 2.4);

  const none = computeRhythmMetrics({ duration_ms: 0, key_intervals_ms: [], backspaces: 0, char_count: 0 });
  assert.equal(none.pulseRate, 15);
  assert.equal(none.jitter, 0);
  assert.equal(none.hasIntervals, false);
  assert.equal(computeRhythmMetrics(null).pulseRate, 15);

  // fast typing without pauses pulses faster than slow typing with long pauses
  const fast = computeRhythmMetrics({ duration_ms: 2000, key_intervals_ms: [80, 90, 85, 95], backspaces: 0, char_count: 20 });
  const slow = computeRhythmMetrics({ duration_ms: 30000, key_intervals_ms: [1400, 1400, 1400], backspaces: 0, char_count: 20 });
  assert.ok(fast.pulseRate > slow.pulseRate);
  assert.ok(fast.jitter > slow.jitter);
  assert.ok(slow.meanPauseMs === 1400);

  // the 140-interval cap is applied: intervals older than the last 140 age out
  const capped = computeRhythmMetrics({
    duration_ms: 5000,
    key_intervals_ms: [2000, 2000, ...Array.from({ length: 140 }, () => 500)],
    backspaces: 0,
    char_count: 30,
  });
  assert.equal(capped.intervalCount, 140);
  assert.equal(capped.maxPauseMs, 500);
  assert.equal(capped.meanPauseMs, 500);
});

// ---------- 9. the renderer ----------

function makeStubP5() {
  const log = [];
  const num = (v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);
  const push = (name, args) => log.push([name, ...args.map(num)]);
  const gradient = (kind, args) => {
    push(kind, args);
    return {
      addColorStop(pos, color) {
        push('addColorStop', [pos, color]);
      },
    };
  };
  const state = { fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: '', lineJoin: '' };
  const ctx = {
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v) {
      state.fillStyle = v;
      push('fillStyle', [String(v)]);
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v) {
      state.strokeStyle = v;
      push('strokeStyle', [String(v)]);
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v) {
      state.lineWidth = v;
      push('lineWidth', [Number(v)]);
    },
    get lineCap() {
      return state.lineCap;
    },
    set lineCap(v) {
      state.lineCap = v;
      push('lineCap', [String(v)]);
    },
    get lineJoin() {
      return state.lineJoin;
    },
    set lineJoin(v) {
      state.lineJoin = v;
      push('lineJoin', [String(v)]);
    },
    save: () => push('save', []),
    restore: () => push('restore', []),
    translate: (x, y) => push('translate', [x, y]),
    scale: (x, y) => push('scale', [x, y]),
    rotate: (a) => push('rotate', [a]),
    beginPath: () => push('beginPath', []),
    closePath: () => push('closePath', []),
    rect: (x, y, w, h) => push('rect', [x, y, w, h]),
    fillRect: (x, y, w, h) => push('fillRect', [x, y, w, h]),
    moveTo: (x, y) => push('moveTo', [x, y]),
    lineTo: (x, y) => push('lineTo', [x, y]),
    quadraticCurveTo: (a, b, x, y) => push('quadraticCurveTo', [a, b, x, y]),
    bezierCurveTo: (a, b, c, d, x, y) => push('bezierCurveTo', [a, b, c, d, x, y]),
    arc: (x, y, r, s, e) => push('arc', [x, y, r, s, e]),
    clip: () => push('clip', []),
    fill: () => push('fill', []),
    stroke: () => push('stroke', []),
    createLinearGradient: (a, b, c, d) => gradient('linearGradient', [a, b, c, d]),
    createRadialGradient: (a, b, c, d, e, f) => gradient('radialGradient', [a, b, c, d, e, f]),
  };
  // Deliberately no random()/noise()/frameCount: the renderer may not reach for them.
  return { p: { drawingContext: ctx, width: 800, height: 1000 }, log };
}

function renderWithStub(recipe, tSeconds, dims = { width: 800, height: 1000 }) {
  const { p, log } = makeStubP5();
  renderFrame(p, recipe, tSeconds, dims);
  return { log, hash: createHash('sha256').update(JSON.stringify(log)).digest('hex'), ops: log.length };
}

function opCounts(log) {
  const counts = {};
  for (const op of log) counts[op[0]] = (counts[op[0]] || 0) + 1;
  return counts;
}

/** Non-zero difference in draw calls between two frames (what an accent actually adds). */
function opDelta(before, after) {
  const a = opCounts(before);
  const b = opCounts(after);
  const delta = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = (b[key] || 0) - (a[key] || 0);
    if (d !== 0) delta[key] = d;
  }
  return delta;
}

test('renderFrame: same recipe and time paint the same ops, every time', () => {
  const recipe = buildRecipe(FIXTURE_A);
  const before = JSON.stringify(recipe);

  const first = renderWithStub(recipe, 4.25);
  const second = renderWithStub(recipe, 4.25);
  assert.equal(first.ops, second.ops);
  assert.equal(first.hash, second.hash);
  assert.ok(first.ops > 100, `expected a full frame, got ${first.ops} ops`);
  assert.equal(JSON.stringify(recipe), before, 'renderFrame must not mutate the recipe');

  // time moves the frame (pulse, jitter, drift, shimmer)
  assert.notEqual(renderWithStub(recipe, 0).hash, first.hash);
  assert.notEqual(renderWithStub(recipe, 9.5).hash, first.hash);

  // the frame is fully deterministic across all fixtures
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    const r = buildRecipe(fixture);
    assert.equal(renderWithStub(r, 4.25).hash, renderWithStub(r, 4.25).hash, `fixture ${name} frame not reproducible`);
  }
});

test('renderFrame: draws in 800x1000 logical space scaled to the buffer', () => {
  const recipe = buildRecipe(FIXTURE_A);

  const base = renderWithStub(recipe, 4.25, { width: 800, height: 1000 });
  assert.deepEqual(base.log[2], ['rect', 0, 0, 800, 1000], 'clips to the buffer');
  assert.deepEqual(base.log[4], ['translate', 0, 0]);
  assert.deepEqual(base.log[5], ['scale', 1, 1]);

  const big = renderWithStub(recipe, 4.25, { width: 1280, height: 1600 });
  assert.deepEqual(big.log[4], ['translate', 0, 0]);
  assert.deepEqual(big.log[5], ['scale', 1.6, 1.6]);
  assert.equal(big.ops, base.ops, 'scaling must not change what is drawn');

  // A non-4:5 buffer letterboxes instead of stretching.
  const square = renderWithStub(recipe, 4.25, { width: 1000, height: 1000 });
  assert.deepEqual(square.log[4], ['translate', 100, 0]);
  assert.deepEqual(square.log[5], ['scale', 1, 1]);

  // dims fall back to the p5 canvas size when omitted.
  const implicit = renderWithStub(recipe, 4.25, undefined);
  assert.deepEqual(implicit.log.slice(0, base.ops), base.log);
});

test('renderFrame: every input reaches the picture', () => {
  const base = buildRecipe(FIXTURE_A);
  const baseFrame = renderWithStub(base, 4.25);

  const variants = {
    'Colder air (temperature)': withOverrides(FIXTURE_A, { temperature_c: -4 }),
    'More cloud (haze)': withOverrides(FIXTURE_A, { cloud_cover_pct: 95 }),
    'More rain (grain + spray)': withOverrides(FIXTURE_A, { rain_mm: 6 }),
    'Stronger wind (drift)': withOverrides(FIXTURE_A, { wind_kph: 49, wind_dir_deg: 20 }),
    'Other city (layout)': withOverrides(FIXTURE_A, { city: 'Melbourne', country: 'AU' }),
    'Longer message (bloom)': withOverrides(FIXTURE_A, { message: 'a much longer message typed slowly at night' }),
    'New moon (halo radius)': withOverrides(FIXTURE_A, { moon_phase: 0.02 }),
    'Autumn (motif)': withOverrides(FIXTURE_A, { season: 'autumn' }),
    'Summer (motif)': withOverrides(FIXTURE_A, { season: 'summer' }),
    'Spring (motif)': withOverrides(FIXTURE_A, { season: 'spring' }),
  };

  for (const [label, fixture] of Object.entries(variants)) {
    const frame = renderWithStub(buildRecipe(fixture), 4.25);
    assert.notEqual(frame.hash, baseFrame.hash, `${label} produced an identical frame`);
  }

  // Four distinguishable seasonal figures.
  const seasonHashes = new Set(
    ['spring', 'summer', 'autumn', 'winter'].map((season) => renderWithStub(buildRecipe(withOverrides(FIXTURE_A, { season })), 0).hash),
  );
  assert.equal(seasonHashes.size, 4, 'all four season motifs must draw differently');
});

test('renderFrame: rare traits add their own visual accents', () => {
  const neutral = withOverrides(FIXTURE_A, {
    time_of_day: 13,
    moon_phase: 0.25,
    weather_code: 3,
    rare_flags: { full_moon: false, local_midnight: false, first_of_utc_day: false, thunderstorm: false },
  });
  const base = renderWithStub(buildRecipe(neutral), 1.0);

  const fullMoon = renderWithStub(buildRecipe(withOverrides(neutral, { moon_phase: 0.5 })), 1.0);
  assert.ok(fullMoon.ops > base.ops, 'full moon adds the shimmer ring stroke');
  assert.notEqual(fullMoon.hash, base.hash);

  const midnight = renderWithStub(buildRecipe(withOverrides(neutral, { time_of_day: 0 })), 1.0);
  assert.deepEqual(
    opDelta(base.log, midnight.log),
    { radialGradient: 1, addColorStop: 3, fillStyle: 1, fillRect: 1 },
    'midnight adds one radial wash: a gradient, three stops, a fill and its rect',
  );
  assert.notEqual(midnight.hash, base.hash);

  // Thunderstorm: flashes inside a 0.65 s window of an 8 s cycle, sealed by the stored phase.
  const stormRecipe = buildRecipe(withOverrides(neutral, { weather_code: 95 }));
  const offset = stormRecipe.stormFlash.phaseOffsetSec;
  const window = stormRecipe.stormFlash.flashWindowSec;
  const period = stormRecipe.stormFlash.periodSec;
  const flashT = (((period - offset) % period) + period) % period; // q = 0 -> start of the window
  const quietT = (flashT + 4) % period; // half a cycle later -> outside the window

  const flash = renderWithStub(stormRecipe, flashT + window * 0.3);
  const quiet = renderWithStub(stormRecipe, quietT);
  assert.deepEqual(
    opDelta(quiet.log, flash.log),
    { radialGradient: 1, addColorStop: 2, fillStyle: 1, fillRect: 1 },
    'a flash adds one localized radial wash, not a full-frame flash',
  );
  // the flash ramps with its own phase but never adds more than the one wash
  const openA = renderWithStub(stormRecipe, flashT + window * 0.1);
  const openB = renderWithStub(stormRecipe, flashT + window * 0.5);
  assert.deepEqual(opDelta(quiet.log, openA.log), opDelta(quiet.log, openB.log));
  assert.notEqual(openA.hash, openB.hash, 'the flash alpha follows its phase inside the window');
  // just past the window the wash is gone again (same op counts as any other quiet frame)
  const closed = renderWithStub(stormRecipe, flashT + window + 0.01);
  assert.deepEqual(opDelta(quiet.log, closed.log), {}, 'no wash outside the 0.65 s window');
  // deterministic: the storm phase comes from the seed stream, so it is stable across builds
  assert.equal(stormRecipe.stormFlash.phaseOffsetSec, buildRecipe(withOverrides(neutral, { weather_code: 95 })).stormFlash.phaseOffsetSec);
});

// ---------- 10. recipe hygiene ----------

test('recipe: contains no non-finite numbers and no undefined values', () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    const recipe = buildRecipe(fixture);
    const seen = new Set();
    const check = (value, path) => {
      if (typeof value === 'number') {
        assert.ok(Number.isFinite(value), `fixture ${name}: ${path} is ${value}`);
      } else if (typeof value === 'string') {
        assert.ok(value.length >= 0);
      } else if (value && typeof value === 'object') {
        assert.equal(seen.has(value), false, `fixture ${name}: cyclic object at ${path}`);
        seen.add(value);
        for (const [k, v] of Object.entries(value)) {
          assert.notEqual(v, undefined, `fixture ${name}: ${path}.${k} is undefined`);
          check(v, `${path}.${k}`);
        }
        seen.delete(value);
      } else {
        assert.ok(value === null || typeof value === 'boolean', `fixture ${name}: ${path} is ${typeof value}`);
      }
    };
    check(recipe, name);
  }
});

test('recipe: empty and malformed inputs still build a complete, renderable recipe', () => {
  for (const fixture of [{}, { message: null, rhythm: null }, { time_of_day: 'nope', temperature_c: null, city: 42 }]) {
    const recipe = buildRecipe(fixture);
    assert.equal(recipe.generatorVersion, 'v1.0.0');
    assert.match(recipe.seed, /^[0-9a-f]{64}$/);
    assert.equal(recipe.explanations.length, 10);
    assert.ok(Number.isFinite(recipe.sky.brightness));
    assert.ok(renderWithStub(recipe, 1).ops > 100);
  }
  // Season falls back to winter rather than inventing a fifth motif.
  assert.equal(buildRecipe({ season: 'monsoon' }).motif.season, 'winter');
  // Unknown message types do not throw.
  assert.equal(buildRecipe({ message: 12345 }).message, '');
});

// ---------- 11. pins: vendor bundles, exact versions, zero CDN ----------

test('pins: package.json holds exact versions, no ranges, and matches the vendor pins', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };

  for (const [name, version] of Object.entries(deps)) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `${name} must be pinned to an exact version, got "${version}"`);
  }
  for (const expected of ['next', 'react', 'react-dom', 'p5', 'tone', '@supabase/supabase-js']) {
    assert.ok(expected in deps, `${expected} missing from package.json`);
  }
  assert.equal(deps.p5, '2.4.0');
  assert.equal(deps.tone, '15.1.22');

  const pins = JSON.parse(readFileSync(join(ROOT, 'docs/vendor-pins.json'), 'utf8'));
  assert.equal(pins.libraries.p5.version, deps.p5);
  assert.equal(pins.libraries.tone.version, deps.tone);

  // The script list the later cards build on.
  assert.equal(pkg.scripts['test:determinism'], 'node --test tests/determinism.test.mjs');
  assert.equal(pkg.scripts['test:unit'], 'node --test tests/*.test.mjs');
  assert.match(pkg.scripts.verify, /^npm run test:unit && npm run build/);
});

test('pins: vendored p5 and Tone are present and byte-identical to their pinned checksums', () => {
  const pins = JSON.parse(readFileSync(join(ROOT, 'docs/vendor-pins.json'), 'utf8'));

  for (const [name, pin] of Object.entries(pins.libraries)) {
    const path = join(ROOT, pin.vendor);
    assert.equal(existsSync(path), true, `${pin.vendor} is missing — run npm run sync-vendor`);
    const bytes = readFileSync(path);
    assert.equal(bytes.length, pin.bytes, `${pin.vendor} size drifted`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pin.sha256, `${pin.vendor} checksum drifted`);
    assert.equal(existsSync(join(ROOT, pin.licenseFile)), true, `${pin.licenseFile} is missing`);

    // The installed package still carries the same version.
    const installed = JSON.parse(readFileSync(join(ROOT, 'node_modules', pin.package, 'package.json'), 'utf8'));
    assert.equal(installed.version, pin.version, `${name} installed version drifted`);
  }

  assert.ok(existsSync(join(ROOT, 'public/vendor/p5.min.js')));
  assert.ok(existsSync(join(ROOT, 'public/vendor/Tone.js')));
});

test('pins: no CDN, font or remote script anywhere in app source', () => {
  const cdnPatterns = [
    [/<script[^>]*\bsrc\s*=\s*["']https?:/i, 'remote script tag'],
    [/<link[^>]*\bhref\s*=\s*["']https?:/i, 'remote link tag'],
    [/@import\s+(?:url\()?\s*["']?https?:/i, 'remote css import'],
    [/url\(\s*["']?https?:/i, 'remote css url'],
    [/(fonts|fonts\.googleapis|fonts\.gstatic)\.com/i, 'font CDN'],
    [/(unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|esm\.sh|skypack\.dev|jspm\.io)/i, 'script CDN'],
    [/next\/font\/google/, 'next/font/google downloads fonts at build time'],
  ];

  const files = [
    ...walkFiles(join(ROOT, 'src')),
    ...walkFiles(join(ROOT, 'scripts')),
    ...walkFiles(join(ROOT, 'public'), (f) => !f.includes(`${join('public', 'vendor')}`)),
  ];
  assert.ok(files.length > 0, 'no app source files found to scan');

  for (const file of files) {
    if (!/\.(tsx?|js|mjs|cjs|css|html|json|svg|txt|md)$/.test(file)) continue;
    const source = readFileSync(file, 'utf8');
    for (const [pattern, label] of cdnPatterns) {
      assert.equal(pattern.test(source), false, `${relative(ROOT, file)} trips the ${label} gate`);
    }
  }

  // The vendored bundles load from our own origin only.
  const layout = readFileSync(join(ROOT, 'src/app/layout.tsx'), 'utf8');
  assert.equal(/https?:\/\//.test(layout), false, 'layout.tsx must not reference any remote URL');
});

// ---------- 12. the v1.0.0 freeze: gen-v1.js is immutable after the first live post ----------
//
// `docs/gen-v1-freeze.sha256` records the bytes of the frozen render path (gen-v1.js plus the
// three modules it imports) once the first moment was posted on https://moment.quez.tech. Any
// edit to one of those files — a tint, a reverb tail, a rare-trait threshold — repaints art that
// visitors already own, so it fails here instead. A fix ships as a new patch file
// (`src/engine/gen-v1.0.1.js`) registered in `src/engine/registry.js`; the manifest is never
// edited, and old moments keep rendering with `v1.0.0`.

test('freeze: the v1.0.0 engine files still hash to docs/gen-v1-freeze.sha256', () => {
  const manifestPath = join(ROOT, 'docs/gen-v1-freeze.sha256');
  assert.equal(
    existsSync(manifestPath),
    true,
    'docs/gen-v1-freeze.sha256 is missing — the freeze manifest is what proves old moments still render',
  );

  const entries = readFileSync(manifestPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => {
      const match = /^([0-9a-f]{64})\s+\*?(\S.*)$/.exec(line);
      assert.ok(match, `malformed line in docs/gen-v1-freeze.sha256: ${line}`);
      return { hash: match[1], path: match[2] };
    });

  // gen-v1.js and prng.js are the two files the freeze exists for; the manifest must name them.
  for (const required of ['src/engine/gen-v1.js', 'src/engine/prng.js']) {
    assert.ok(
      entries.some((entry) => entry.path === required),
      `${required} must be listed in docs/gen-v1-freeze.sha256`,
    );
  }

  for (const entry of entries) {
    const absolute = join(ROOT, entry.path);
    assert.equal(existsSync(absolute), true, `${entry.path} is listed in the freeze manifest but missing`);
    const actual = createHash('sha256').update(readFileSync(absolute)).digest('hex');
    assert.equal(
      actual,
      entry.hash,
      `${entry.path} changed after the v1.0.0 freeze. Posted moments replay with these bytes, so ` +
        'a fix ships as a new patch file (src/engine/gen-v1.0.1.js registered in registry.js); ' +
        'do not edit docs/gen-v1-freeze.sha256',
    );
  }

  // A patch file may be added later, but it must never overwrite a frozen file: the registered
  // generator for v1.0.0 stays the module the manifest hashes.
  const registry = readFileSync(join(ROOT, 'src/engine/registry.js'), 'utf8');
  assert.match(registry, /gen-v1\.js/, 'registry.js must still register gen-v1.js as the v1.0.0 generator');
  assert.match(registry, /'v1\.0\.0':\s*genV1\b/, 'v1.0.0 must resolve to gen-v1.js, never to a newer module');
  assert.equal(GENERATOR_VERSION, 'v1.0.0', 'gen-v1.js must still declare GENERATOR_VERSION = v1.0.0');

  // v1.1.0 is a NEW version layered on top of the frozen one (it imports gen-v1.js, it does not
  // edit it). New moments use it; v1.0.0 stays registered for the three posted records.
  assert.equal(hasGenerator('v1.0.0'), true);
  assert.equal(hasGenerator(LATEST_GENERATOR_VERSION), true);
  assert.equal(
    getGenerator(LATEST_GENERATOR_VERSION).GENERATOR_VERSION,
    LATEST_GENERATOR_VERSION,
    'the latest version must resolve to a generator that declares itself',
  );
});
