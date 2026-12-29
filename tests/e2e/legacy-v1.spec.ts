// Moment — the v1.0.0 replay guard.
//
// The 2026-12-29 sound revision shipped as a new generator version (v1.1.0) so the three v1.0.0
// records posted before it (seq 33, 35, 40) keep their generator, their cathedral score and their
// pixels. This spec re-proves that against the live records on every `npm run verify`: the seed
// and palette hash the page derives must equal the stored ones, the frame painted from the record
// at the stored `snapshot_t` must match the saved snapshot inside the 2% gate, the summary must
// still be the ten v1.0.0 rows with no sound row, and a tap must still start the cathedral score.
//
// It skips (rather than fails) when a record is no longer on the public board — a hidden or
// deleted row is an owner decision, not a regression.

import { expect, test } from '@playwright/test';

import { measureReplayPixelDiff } from './helpers';

interface LegacyMoment {
  id: string;
  seq: number;
  stamp: string;
  seed: string;
  palette_hash: string;
  snapshot_url: string;
  generator_version: string;
  raw_inputs: { snapshot_t: number };
}

/** The v1.0.0 moments posted before the sound revision. */
const LEGACY_IDS = [
  'f13b2a9c-e874-458a-bb0a-0b47db9d0e4c',
  '6de7122c-9d5a-40f4-857e-462f182a9bb1',
  '72417f6b-5aaf-485b-b92a-0c262ef3ac8b',
];

test('v1.0.0 moments still replay against their stored snapshots with the cathedral score', async ({ page, request }) => {
  const response = await request.get('/api/moments?limit=100');
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { moments: LegacyMoment[] };
  const legacy = body.moments.filter((moment) => LEGACY_IDS.includes(moment.id));
  test.skip(legacy.length === 0, 'none of the v1.0.0 moments are on the public board');
  expect(legacy.length).toBe(LEGACY_IDS.length);

  for (const moment of legacy) {
    expect(moment.generator_version).toBe('v1.0.0');
    await page.goto(`/m/${moment.id}?verifySnapshot=1`);
    await page.waitForFunction(
      () => Boolean((window as unknown as { __MOMENT_REPLAY_READY__?: unknown }).__MOMENT_REPLAY_READY__),
      null,
      { timeout: 30000 },
    );
    const ready = await page.evaluate(
      () =>
        (
          window as unknown as {
            __MOMENT_REPLAY_READY__: { seed: string; paletteHash: string; snapshot_t: number; mode: string };
          }
        ).__MOMENT_REPLAY_READY__,
    );
    expect(ready.seed).toBe(moment.seed);
    expect(ready.paletteHash).toBe(moment.palette_hash);
    expect(ready.snapshot_t).toBe(moment.raw_inputs.snapshot_t);
    expect(ready.mode).toBe('verify');

    const measured = await measureReplayPixelDiff(page, moment.snapshot_url);
    console.log(
      `[legacy] seq ${moment.seq} ${moment.stamp}: seed + palette ${ready.paletteHash.slice(0, 12)} ok, ` +
        `pixel diff ${(measured.diff * 100).toFixed(3)}% (${measured.width}x${measured.height} vs ` +
        `${measured.storedWidth}x${measured.storedHeight})`,
    );
    expect(measured.diff, 'the v1.0.0 frame must match its stored snapshot').toBeLessThan(0.02);

    // The summary is the v1.0.0 ten rows: no device row and no sound-lane row.
    await expect(page.locator('.erow--summary')).toHaveCount(10);
    await expect(page.locator('.erow--summary[data-key="device_type"]')).toHaveCount(0);
    await expect(page.locator('.erow--sound')).toHaveCount(0);
  }

  // A tap still starts the v1.0.0 score — the cathedral controller, not the vinyl-bar record.
  const first = legacy[0];
  await page.goto(`/m/${first.id}`);
  await page.locator('[data-live-replay]').click();
  await expect(page.locator('.replay-canvas canvas')).toBeVisible({ timeout: 20000 });
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (window as unknown as { __MOMENT_AUDIO__?: { getState(): string } }).__MOMENT_AUDIO__?.getState() ?? 'none',
        ),
      { timeout: 20000 },
    )
    .toBe('running');
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (window as unknown as { __MOMENT_AUDIO__?: { getLevel(): number } }).__MOMENT_AUDIO__?.getLevel() ?? 0,
        ),
      { timeout: 20000 },
    )
    .toBeGreaterThan(0.0005);
  const hasVinylBarHandle = await page.evaluate(
    () => typeof (window as unknown as { __MOMENT_AUDIO__?: { getLane?: unknown } }).__MOMENT_AUDIO__?.getLane,
  );
  console.log(`[legacy] live replay of seq ${first.seq}: cathedral score running (getLane is ${hasVinylBarHandle})`);
  expect(hasVinylBarHandle).toBe('undefined');
});
