// Moment — the v1.0.0 replay guard (the compatibility gate).
//
// The 2026-12-29 sound revision shipped as a new generator version (v1.1.0) so the three v1.0.0
// records posted before it (seq 33, 35, 40) keep their generator, their cathedral score and their
// pixels. Their exact records and snapshot bytes are pinned in `tests/fixtures/legacy-v1` (pulled
// read-only from the live public API) and seeded into the isolated backend by global setup under
// their real ids. This spec re-proves the gate against the candidate build on every run:
//
//   * the record is fetched by EXACT id and must exist (no list scan, no skip — a missing pinned
//     record is a failure, not an owner decision, because the fixture is ours);
//   * the seed and palette hash the page derives must equal the stored ones;
//   * the frame painted from the record at the stored `snapshot_t` must match the pinned snapshot
//     bytes inside the 2% gate;
//   * the summary must still be the ten v1.0.0 rows with no sound row;
//   * a tap must still start the cathedral score.
//
// The shared live project is not read or written here. `scripts/legacy-live-check.mjs` does the
// read-only exact-ID comparison against https://moment.quez.tech by hand when that is wanted.

import { expect, test } from '@playwright/test';

import { LEGACY_FIXTURE_IDS, readLegacyFixtures, type LegacyFixture } from './db';
import { measureReplayPixelDiff } from './helpers';

interface PublicMomentResponse {
  moment: LegacyFixture & {
    snapshot_url: string;
    thumbnail_url: string;
    raw_inputs: LegacyFixture['raw_inputs'];
  };
}

test.describe.serial('v1.0.0 compatibility gate (pinned fixtures)', () => {
  test('every pinned v1.0.0 record exists by exact id and replays against its stored snapshot with the cathedral score', async ({
    page,
    request,
  }) => {
    const fixtures = readLegacyFixtures();
    expect(fixtures.map((f) => f.id).sort()).toEqual([...LEGACY_FIXTURE_IDS].sort());

    for (const fixture of fixtures) {
      // Exact-ID read: the record must be there. No list query, no test.skip.
      const response = await request.get(`/api/moments/${fixture.id}`);
      expect(
        response.status(),
        `pinned v1.0.0 fixture ${fixture.id} (seq ${fixture.seq}) must exist in the isolated backend`,
      ).toBe(200);
      const body = (await response.json()) as PublicMomentResponse;
      const moment = body.moment;

      expect(moment.id).toBe(fixture.id);
      expect(moment.generator_version).toBe('v1.0.0');
      expect(moment.seed).toBe(fixture.seed);
      expect(moment.palette_hash).toBe(fixture.palette_hash);
      expect(moment.raw_inputs.snapshot_t).toBe(fixture.raw_inputs.snapshot_t);
      expect(moment.snapshot_url.endsWith(`/snapshots/${fixture.id}/full.webp`)).toBe(true);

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
      expect(ready.seed).toBe(fixture.seed);
      expect(ready.paletteHash).toBe(fixture.palette_hash);
      expect(ready.snapshot_t).toBe(fixture.raw_inputs.snapshot_t);
      expect(ready.mode).toBe('verify');

      const measured = await measureReplayPixelDiff(page, moment.snapshot_url);
      console.log(
        `[legacy] seq ${fixture.seq} ${fixture.stamp}: seed + palette ${ready.paletteHash.slice(0, 12)} ok, ` +
          `pixel diff ${(measured.diff * 100).toFixed(3)}% (${measured.width}x${measured.height} vs ` +
          `${measured.storedWidth}x${measured.storedHeight})`,
      );
      expect(measured.diff, 'the v1.0.0 frame must match its stored snapshot').toBeLessThan(0.02);

      // The summary is the v1.0.0 ten rows: no device row and no sound-lane row.
      await expect(page.locator('.erow--summary')).toHaveCount(10);
      await expect(page.locator('.erow--summary[data-key="device_type"]')).toHaveCount(0);
      await expect(page.locator('.erow--sound')).toHaveCount(0);
    }
  });

  test('a tap on a pinned v1.0.0 record still starts the cathedral score (not the vinyl-bar record)', async ({ page }) => {
    const first = readLegacyFixtures().sort((a, b) => a.seq - b.seq)[0];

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
});
