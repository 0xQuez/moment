// Moment — client-side unit tests: snapshot geometry, design-token sync, vendor pin and the
// audio module's import-safety.
//
// Run: npm run test:unit   (node --test tests/*.test.mjs)

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SNAPSHOT_HEIGHT,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_MAX_HEIGHT,
  SNAPSHOT_WIDTH,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_WIDTH,
  estimateDataUrlBytes,
  roundSnapshotTime,
} from '../src/lib/snapshot.ts';
import { createCathedralAudio } from '../src/audio/cathedral.js';
import { DIAGNOSTIC_GETTERS, DIAGNOSTICS_GLOBAL } from '../src/audio/diagnostics.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('snapshot: full image is strictly 4:5, 800x1000, capped under 1600 px tall', () => {
  assert.equal(SNAPSHOT_WIDTH, 800);
  assert.equal(SNAPSHOT_HEIGHT, 1000);
  assert.equal(SNAPSHOT_WIDTH * 5, SNAPSHOT_HEIGHT * 4, 'width:height must be 4:5');
  assert.ok(SNAPSHOT_HEIGHT <= SNAPSHOT_MAX_HEIGHT, 'snapshot must never exceed the 1600 px cap');
  assert.equal(SNAPSHOT_MAX_HEIGHT, 1600);
  assert.equal(SNAPSHOT_MAX_BYTES, 4 * 1024 * 1024);
});

test('snapshot: thumbnail is strictly 4:5 at 384x480 with the server 512 KB cap', () => {
  assert.equal(THUMBNAIL_WIDTH, 384);
  assert.equal(THUMBNAIL_HEIGHT, 480);
  assert.equal(THUMBNAIL_WIDTH * 5, THUMBNAIL_HEIGHT * 4);
  assert.equal(THUMBNAIL_MAX_BYTES, 512 * 1024);
});

test('snapshot: snapshot_t is recorded to exactly three decimals of milliseconds', () => {
  assert.equal(roundSnapshotTime(0), 0);
  assert.equal(roundSnapshotTime(0.7544), 0.754);
  assert.equal(roundSnapshotTime(1.7786), 1.779);
  assert.equal(roundSnapshotTime(-3), 0);
  assert.equal(roundSnapshotTime(Number.NaN), 0);
  assert.equal(roundSnapshotTime(Number.POSITIVE_INFINITY), 0);
  // Round-tripping through the millisecond grid is stable (replay paints the same frame).
  for (const t of [0.001, 2.3456, 61.9999, 3599.123]) {
    const once = roundSnapshotTime(t);
    assert.equal(roundSnapshotTime(once), once);
    assert.equal(Math.round(once * 1000) / 1000, once);
  }
});

test('snapshot: data-URL size estimate matches the base64 length rule the server uses', () => {
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  assert.equal(estimateDataUrlBytes(png), 4);
  assert.equal(estimateDataUrlBytes('not-a-data-url'), 0);
  assert.equal(estimateDataUrlBytes('data:image/webp;base64,AAAA'), 3);
});

test('design tokens: every ui.color and rare-trait badge value in globals.css matches design-tokens.json', () => {
  const tokens = JSON.parse(read('docs/design-tokens.json'));
  const css = read('src/app/globals.css');

  const cssVar = (name) => {
    const match = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(css);
    assert.ok(match, `globals.css is missing --${name}`);
    return match[1].trim().toLowerCase();
  };

  const kebab = (key) => key.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  for (const [key, value] of Object.entries(tokens.ui.color)) {
    assert.equal(cssVar(kebab(key)), value.toLowerCase(), `ui.color.${key} drifted from docs/design-tokens.json`);
  }
  assert.equal(cssVar('matte-color'), tokens.canvas.matteColor.toLowerCase());

  const badgeVars = {
    full_moon: ['full-moon', 'badge'],
    local_midnight: ['local-midnight', 'badge'],
    thunderstorm: ['thunderstorm', 'badge'],
  };
  for (const [trait, [slug, field]] of Object.entries(badgeVars)) {
    const badge = tokens.rareTraits[trait][field];
    assert.equal(cssVar(`badge-${slug}-fg`), badge.foreground.toLowerCase(), `${trait} badge foreground drifted`);
    assert.equal(cssVar(`badge-${slug}-bg`), badge.background.toLowerCase(), `${trait} badge background drifted`);
  }
  assert.equal(cssVar('badge-first-of-day-fg'), tokens.rareTraits.first_of_utc_day.badge.foreground.toLowerCase());
  assert.equal(cssVar('badge-first-of-day-bg'), tokens.rareTraits.first_of_utc_day.badge.background.toLowerCase());
  assert.equal(cssVar('badge-first-of-day-stamp-bg'), tokens.rareTraits.first_of_utc_day.stampBackground.toLowerCase());
  assert.equal(cssVar('badge-first-of-day-stamp-fg'), tokens.rareTraits.first_of_utc_day.accent.toLowerCase());

  // Layout + motion primitives the page depends on.
  assert.equal(cssVar('stage-max'), `${tokens.ui.layoutPx.stageMax}px`);
  assert.equal(cssVar('editor-max'), `${tokens.ui.layoutPx.editorMax}px`);
  assert.equal(cssVar('radius-badge'), `${tokens.ui.radiusPx.badge}px`);
  assert.equal(cssVar('radius-control'), `${tokens.ui.radiusPx.control}px`);
  assert.equal(cssVar('record-turn-ms'), `${tokens.ui.motion.recordTurnMs}ms`);
  assert.equal(cssVar('control-ms'), `${tokens.ui.motion.controlMs}ms`);
  assert.equal(cssVar('ease'), tokens.ui.motion.easeOut.toLowerCase());
});

test('pins: the vendored p5 build is the pinned upstream bytes plus the documented i18n patch, with no remote translation fetch', () => {
  const pins = JSON.parse(read('docs/vendor-pins.json'));
  const pin = pins.libraries.p5;

  // The pinned vendored bytes are what the browser loads.
  const vendorBytes = readFileSync(join(ROOT, pin.vendor));
  const vendorText = vendorBytes.toString('utf8');
  assert.equal(
    createHash('sha256').update(vendorBytes).digest('hex'),
    pin.sha256,
    'public/vendor/p5.min.js drifted from docs/vendor-pins.json — run npm run sync-vendor',
  );
  assert.equal(vendorBytes.length, pin.bytes);

  // It is exactly the upstream file with one documented patch applied.
  assert.ok(pin.patch, 'the p5 pin must record its patch');
  assert.equal(pin.upstreamSha256, pin.patch.upstreamSha256);
  const patch = JSON.parse(read(pin.patch.file));
  assert.equal(patch.package, 'p5');
  assert.equal(patch.version, pin.version);
  const upstreamText = readFileSync(join(ROOT, 'node_modules/p5/lib/p5.min.js'), 'utf8');
  assert.equal(
    createHash('sha256').update(upstreamText, 'utf8').digest('hex'),
    pin.upstreamSha256,
    'node_modules/p5/lib/p5.min.js is not the pinned upstream build',
  );
  assert.equal(upstreamText.split(patch.oldText).length - 1, 1, 'the patch target must match upstream exactly once');
  assert.equal(
    upstreamText.replace(patch.oldText, patch.newText),
    vendorText,
    'the vendored p5 must be upstream + the patch, nothing else',
  );

  // The loader that fetched a hosted translation JSON is gone, so p5 cannot make that request
  // on any storage state (private mode, blocked cookies, sandboxed frame).
  assert.equal(/extracted\.json/.test(vendorText), false, 'the bundled i18n fallback fetch is still present');
  assert.equal(/\/translations\//.test(vendorText), false, 'the bundled i18n translation path is still present');

  // The app no longer primes browser storage for p5: the bundle's behaviour cannot depend on it.
  const client = read('src/lib/vendor-client.ts');
  assert.equal(/localStorage/.test(client), false, 'vendor-client.ts must not depend on localStorage');
});

test('audio: the cathedral module imports in Node without touching window and exposes its controller', () => {
  const audio = createCathedralAudio();
  for (const method of ['attachGestureUnlock', 'startFromGesture', 'updateRecipe', 'setMuted', 'isMuted', 'getState', 'dispose']) {
    assert.equal(typeof audio[method], 'function', `cathedral audio is missing ${method}()`);
  }
  assert.equal(audio.getState(), 'idle');
  assert.equal(audio.isMuted(), false);
  // No gesture has happened: setting a recipe and muting must be inert, never throw.
  audio.updateRecipe({ audio: { baseFreq: 110, night: 1, nightPitchMultiplier: 2 / 3, tempoMultiplier: 1.3, chordWidth: 19, padLayers: 4, reverbDecaySec: 8, reverbWet: 0.43, pulseBpm: 26, rareEffects: {} } });
  audio.setMuted(true);
  assert.equal(audio.isMuted(), true);
  audio.setMuted(false);
  audio.dispose();
  assert.equal(audio.getState(), 'disposed');

  // The module is purely synthesized: no audio files, no IR samples, no URLs.
  const source = read('src/audio/cathedral.js');
  assert.equal(/https?:\/\//.test(source), false, 'cathedral.js must not reference any URL');
  assert.equal(/\.(mp3|ogg|wav|m4a|aiff)\b/i.test(source), false, 'cathedral.js must not reference audio files');
  assert.equal(/fetch\(|XMLHttpRequest/.test(source), false, 'cathedral.js must not fetch anything');
});

test('audio: the controller reads every lever from recipe.audio', () => {
  const source = read('src/audio/cathedral.js');
  for (const field of [
    'baseFreq',
    'nightPitchMultiplier',
    'tempoMultiplier',
    'chordWidth',
    'padLayers',
    'reverbDecaySec',
    'reverbWet',
    'pulseBpm',
    'rareEffects',
    'full_moon',
    'local_midnight',
    'thunderstorm',
  ]) {
    assert.ok(source.includes(field), `cathedral.js never reads recipe.audio.${field}`);
  }
  assert.ok(source.includes('pointerdown') && source.includes('keydown'), 'first-gesture unlock must listen to pointerdown + keydown');
  assert.ok(source.includes('Tone.Reverb') || source.includes('new T.Reverb'), 'the long reverb must be a procedurally generated Tone.Reverb');
});

// ---------- the browser diagnostics handle is read-only everywhere ----------

test('audio: the published diagnostics handle is the read-only facade, and nothing else writes it', () => {
  // The facade's allowlist is exactly the observational getters — no setter, no mutator.
  assert.deepEqual([...DIAGNOSTIC_GETTERS].sort(), [
    'getActivation',
    'getDrumsOn',
    'getLane',
    'getLevel',
    'getRumbleLevel',
    'getState',
    'hasPendingIntent',
  ]);
  for (const name of DIAGNOSTIC_GETTERS) {
    assert.match(name, /^(get|has)[A-Z]/, `${name} is not an observational getter`);
  }
  for (const mutator of [
    'startFromGesture',
    'attachGestureUnlock',
    'notifyToneReady',
    'holdSilent',
    'updateRecipe',
    'setMuted',
    'setDrumsOn',
    'freezeDrums',
    'resetDrumsGate',
    'dispose',
  ]) {
    assert.equal(DIAGNOSTIC_GETTERS.includes(mutator), false, `${mutator} must never be published`);
  }

  // Only the diagnostics module may name the global: every publication site goes through it, so
  // the raw controller (startFromGesture / holdSilent / dispose / ...) never reaches the page.
  const named = [];
  const walk = (rel) => {
    for (const entry of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && read(child).includes(DIAGNOSTICS_GLOBAL)) named.push(child);
    }
  };
  walk('src');
  assert.deepEqual(named, ['src/audio/diagnostics.js'], 'no other source file may name the diagnostics global');

  const home = read('src/app/page.tsx');
  const replay = read('src/components/ReplayPlayer.tsx');
  assert.equal(
    home.includes('publishAudioDiagnostics('),
    true,
    'page.tsx must publish the read-only facade',
  );
  assert.equal(
    (replay.match(/publishDiagnostics\(audio\)/g) ?? []).length,
    2,
    'ReplayPlayer must publish the read-only facade at both score-creation sites (tap prime + retry)',
  );
  for (const [name, source] of [
    ['page.tsx', home],
    ['ReplayPlayer.tsx', replay],
  ]) {
    assert.equal(/__MOMENT_AUDIO__/.test(source), false, `${name} must not touch the global itself`);
    assert.equal(/__MOMENT_AUDIO__\s*=/.test(source), false, `${name} must not assign a controller to the global`);
  }

  // The review's failing check, spelled out: the raw controller publication is gone everywhere.
  const rawPublication = /\.\s*__MOMENT_AUDIO__\s*=\s*(audio|controller)\b/;
  for (const rel of ['src/app/page.tsx', 'src/components/ReplayPlayer.tsx', 'src/components/MomentDetail.tsx']) {
    assert.equal(rawPublication.test(read(rel)), false, `${rel} still publishes a controller`);
  }
});
