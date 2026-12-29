// Moment — unit tests for the replay snapshot gate's maths (`src/lib/snapshot-gate.ts`).
//
// The browser runs `meanAbsDiffNormalized` on two 800x1000 RGBA buffers; these vectors pin the
// exact arithmetic (RGB channels only, normalised to 0..1, a size mismatch is a failure) and the
// 2% threshold the nightly comparison and the live gate both use.
//
// Run: npm run test:unit   (node --test tests/*.test.mjs)

import test from 'node:test';
import assert from 'node:assert/strict';

import { SNAPSHOT_DIFF_THRESHOLD, meanAbsDiffNormalized } from '../src/lib/snapshot-gate.ts';

const rgba = (...pixels) => Uint8ClampedArray.from(pixels.flatMap(([r, g, b, a = 255]) => [r, g, b, a]));

test('snapshot gate: the pass threshold is 2% mean absolute difference', () => {
  assert.equal(SNAPSHOT_DIFF_THRESHOLD, 0.02);
});

test('snapshot gate: identical frames are a 0 difference', () => {
  const frame = rgba([10, 20, 30], [200, 100, 50], [0, 0, 0]);
  assert.equal(meanAbsDiffNormalized(frame, frame), 0);
});

test('snapshot gate: alpha is ignored and RGB is averaged per channel', () => {
  // Two pixels, one channel off by 51 on both: 102 / (2 pixels * 3 channels * 255)
  const a = rgba([0, 0, 0, 255], [100, 100, 100, 255]);
  const b = rgba([51, 0, 0, 0], [151, 100, 100, 12]);
  assert.ok(Math.abs(meanAbsDiffNormalized(a, b) - 102 / (2 * 3 * 255)) < 1e-12);
});

test('snapshot gate: pure black against pure white is exactly 1', () => {
  const black = rgba([0, 0, 0], [0, 0, 0]);
  const white = rgba([255, 255, 255], [255, 255, 255]);
  assert.equal(meanAbsDiffNormalized(black, white), 1);
});

test('snapshot gate: a size mismatch and an empty buffer both fail at 1', () => {
  const one = rgba([1, 2, 3]);
  const two = rgba([1, 2, 3], [4, 5, 6]);
  assert.equal(meanAbsDiffNormalized(one, two), 1);
  assert.equal(meanAbsDiffNormalized(new Uint8ClampedArray(0), new Uint8ClampedArray(0)), 1);
});

test('snapshot gate: a WebP-sized loss stays far under the 2% gate', () => {
  // A uniform frame shifted by a few code values everywhere (what lossy WebP does to flat areas).
  const pixels = 800 * 1000;
  const a = new Uint8ClampedArray(pixels * 4);
  const b = new Uint8ClampedArray(pixels * 4);
  for (let i = 0; i < pixels * 4; i += 4) {
    a[i] = 120;
    a[i + 1] = 140;
    a[i + 2] = 160;
    b[i] = 123;
    b[i + 1] = 143;
    b[i + 2] = 163;
  }
  const diff = meanAbsDiffNormalized(a, b);
  assert.ok(Math.abs(diff - 3 / 255) < 1e-9, `expected ${3 / 255}, got ${diff}`);
  assert.ok(diff < SNAPSHOT_DIFF_THRESHOLD);
});
