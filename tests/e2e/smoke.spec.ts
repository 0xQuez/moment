// Moment — the Playwright smoke suite (design-spec §7 "QA gate"; PLAN "Snapshot compare pass
// threshold: mean absolute pixel difference under 2% AND palette hash match").
//
// One spec, run twice: the `desktop` project (1280x800) and the `mobile` project (390x844). The
// tests are serial because they tell one story: load `/` → two worlds → edit the message →
// post → verify the snapshot → force the failure path → revisit. Each test talks to the run's
// disposable backend; `global-setup.ts` seeds the sentinel + pinned legacy rows on an empty
// backend and every moment the run posts is recorded in the run ledger (`trackMoment`) so
// `global-teardown.ts` deletes exactly those ids/keys (see tests/e2e/db.ts).

import { expect, test, type BrowserContext, type Page, type ViewportSize } from '@playwright/test';

import { E2E_MESSAGE_PREFIX, publicSnapshotUrlPrefix, trackMoment } from './db';
import {
  measureReplayPixelDiff,
  meanAbsDiff,
  openDraft,
  readDraftSignature,
  trackPage,
  unexpectedBadResponses,
  unexpectedConsoleErrors,
  waitForReveal,
  type PageProbe,
} from './helpers';

interface PostedMoment {
  id: string;
  seq: number;
  stamp: string;
  seed: string;
  palette_hash: string;
  snapshot_url: string;
  thumbnail_url: string;
  generator_version: string;
  raw_inputs: {
    message: string;
    snapshot_t: number;
    city: string;
    country: string;
    device_type?: string;
    dwell_threshold_sec?: number;
    dwell_sec?: number;
  };
  flags: Record<string, boolean>;
}

interface ReplayReady {
  id: string;
  seed: string;
  paletteHash: string;
  snapshot_t: number;
  mode: string;
}

const FALLBACK_VIEWPORT: ViewportSize = { width: 1280, height: 800 };

let context: BrowserContext;
let page: Page;
let probe: PageProbe;
let posted: PostedMoment | null = null;

test.describe.serial('Moment smoke', () => {
  test.beforeAll(async ({ browser }, testInfo) => {
    const viewport = testInfo.project.use.viewport ?? FALLBACK_VIEWPORT;
    context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      baseURL: testInfo.project.use.baseURL,
    });
    page = await context.newPage();
    probe = trackPage(page);
  });

  test.afterAll(async () => {
    await context?.close();
  });

  // ---------------------------------------------------------------------------------------------
  // 1. `/` first paint: vinyl + message box, no prompts, no errors, zero external requests
  // ---------------------------------------------------------------------------------------------
  test('1. / paints the vinyl loader and message box at once with no prompts, no errors and zero external requests', async () => {
    // Hold the world response so frame 0 can actually be observed.
    await page.route('**/api/world**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    await expect(page.locator('.vinyl-svg')).toBeVisible();
    await expect(page.locator('.vinyl-status')).toHaveText('Making your moment…');
    await expect(page.locator('#moment-message')).toBeVisible();
    await expect(page.locator('.stage')).toHaveAttribute('data-stage', '0');
    expect(await page.locator('dialog[open]').count(), 'no dialog is open on frame 0').toBe(0);

    await waitForReveal(page);
    await page.unroute('**/api/world**');

    expect(probe.dialogs, 'no permission / confirm / alert dialog may ever appear').toEqual([]);
    expect(probe.cdn, 'no CDN host may be contacted').toEqual([]);
    expect(probe.external, 'only our origin and the public snapshot bucket may be contacted').toEqual([]);
    expect(probe.consoleErrors).toEqual([]);
    expect(probe.pageErrors).toEqual([]);
    expect(unexpectedBadResponses(probe)).toEqual([]);
  });

  // ---------------------------------------------------------------------------------------------
  // 2. Two different worlds → different seed, palette and pixels
  // ---------------------------------------------------------------------------------------------
  test('2. two different worlds produce different seeds, palettes and canvas pixels', async () => {
    await openDraft(page, '/?city=Tokyo&clock=2.5');
    const tokyo = await readDraftSignature(page);

    await openDraft(page, '/?city=Dania%20Beach&clock=13.0');
    const beach = await readDraftSignature(page);

    const diff = meanAbsDiff(tokyo.sample, beach.sample);
    console.log(`[e2e] world-vs-world canvas diff ${(diff * 100).toFixed(2)}%`);

    expect(tokyo.generatorVersion).toBe('v1.1.0');
    expect(beach.generatorVersion).toBe('v1.1.0');
    expect(tokyo.canvasWidth).toBe(800);
    expect(tokyo.canvasHeight).toBe(1000);
    expect(tokyo.seed).not.toBe(beach.seed);
    expect(tokyo.paletteHash).not.toBe(beach.paletteHash);
    expect(diff, 'the two worlds must look visibly different').toBeGreaterThan(0.05);

    // The rows describe the world that is actually loaded.
    await expect(page.locator('.erow[data-key="time_of_day"] .erow-value')).toHaveText('13:00 local');
    await expect(page.locator('.erow[data-key="city"] .erow-value')).toHaveText('Dania Beach, US');
  });

  // ---------------------------------------------------------------------------------------------
  // 3. Editing one personal input + the explanation rows + the sound lane row
  // ---------------------------------------------------------------------------------------------
  test('3. editing the message changes the seed and the canvas live, and the explanation rows render with 9 locked, 2 editable and a sound lane row', async () => {
    await openDraft(page, '/?city=Tokyo&clock=2.5');

    // Eleven v1.1.0 inputs: nine Locked world rows, Typing rhythm, and the message textarea.
    await expect(page.locator('.erow:not(.erow--sound)')).toHaveCount(10);
    await expect(page.locator('.chip--locked')).toHaveCount(9);
    await expect(page.locator('[data-chip="editable"]')).toHaveCount(1);
    await expect(page.locator('[data-chip="rhythm"]')).toHaveCount(1);
    await expect(page.locator('textarea')).toHaveCount(1);

    const labels = await page.locator('.erow:not(.erow--sound) .erow-label > span:first-child').allTextContents();
    expect(labels).toEqual([
      'Typing rhythm',
      'Time of day',
      'Temperature',
      'Cloud cover',
      'Rain',
      'Wind',
      'City',
      'Moon phase',
      'Season',
      'Device',
    ]);

    await expect(page.locator('.erow[data-key="time_of_day"] .erow-value')).toHaveText('02:30 local');
    await expect(page.locator('.erow[data-key="city"] .erow-value')).toHaveText('Tokyo, JP');
    await expect(page.locator('.erow[data-key="device_type"] .erow-value')).toHaveText(/^(Desktop|Mobile|Tablet)$/);
    await expect(page.locator('.erow[data-key="temperature_c"] .erow-value')).toHaveText(/-?\d+(\.\d)?°C/);
    await expect(page.locator('.erow[data-key="cloud_cover_pct"] .erow-value')).toHaveText(/\d+%/);
    await expect(page.locator('.erow[data-key="rain_mm"] .erow-value')).toHaveText(/\d+(\.\d)? mm/);
    await expect(page.locator('.erow[data-key="wind_kph"] .erow-value')).toHaveText(/.+/);
    await expect(page.locator('.erow[data-key="moon_phase"] .erow-value')).toHaveText(
      /^(New moon|Waxing crescent|First quarter|Waxing gibbous|Full moon|Waning gibbous|Last quarter|Waning crescent)$/,
    );
    await expect(page.locator('.erow[data-key="season"] .erow-value')).toHaveText(/^(Spring|Summer|Autumn|Winter)$/);
    await expect(page.locator('.erow[data-key="rhythm"] .erow-value')).toHaveText('Steady pulse');
    await expect(page.locator('label[for="moment-message"]')).toHaveText('Your message');

    // The v1.1.0 sound lane row: the lane name, all eleven weight/contribution lines, the dwell rule.
    await expect(page.locator('.erow--sound .erow-value--lane')).toHaveText(
      /^(Soul jazz|Jazz funk|City pop|Mellow groove|Soft house|Boom-bap)$/,
    );
    await expect(page.locator('.erow--sound .sound-contributions li')).toHaveCount(11);
    await expect(page.locator('.erow--sound .sound-contributions li[data-sound-input="city"]')).toContainText('weight 1.6');
    await expect(page.locator('.erow--sound .sound-contributions li[data-sound-input="device_type"]')).toContainText(
      'weight 0.8',
    );
    await expect(page.locator('.erow--sound .sound-dwell')).toContainText('never change which lane is picked');

    const before = await readDraftSignature(page);

    // Change one personal input — the message — which also records a new typing rhythm.
    await page.locator('#moment-message').click();
    await page.locator('#moment-message').pressSequentially('slow light over water', { delay: 45 });
    await expect(page.locator('#message-counter')).toHaveText('21/140');
    await expect(page.locator('.erow[data-key="rhythm"] .erow-value')).toHaveText(/\d+ beats\/min/);

    await expect
      .poll(async () => (await readDraftSignature(page)).seed, { timeout: 15000 })
      .not.toBe(before.seed);
    const after = await readDraftSignature(page);
    expect(after.seed).not.toBe(before.seed);
    expect(after.paletteHash, 'the message moves scale, not the palette').toBe(before.paletteHash);

    const diff = meanAbsDiff(before.sample, after.sample);
    console.log(`[e2e] message-edit canvas diff ${(diff * 100).toFixed(2)}%`);
    expect(diff, 'typing must visibly repaint the canvas').toBeGreaterThan(0.001);
  });

  // ---------------------------------------------------------------------------------------------
  // 4. Posting: empty blocked, link rejected by the API, valid post freezes + appears
  // ---------------------------------------------------------------------------------------------
  test('4. posting refuses an empty message, rejects a link at the API, then freezes a valid moment on /board and /m/[id]', async () => {
    await openDraft(page, '/?city=Tokyo');

    let postCalls = 0;
    page.on('request', (request) => {
      if (request.method() !== 'POST') return;
      if (new URL(request.url()).pathname === '/api/moments') postCalls += 1;
    });

    const isMomentPost = (url: string, method: string) =>
      method === 'POST' && new URL(url).pathname === '/api/moments';

    const postButton = page.locator('.post-block .cta');
    await expect(postButton).toHaveText('Post moment');
    await expect(postButton).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('#post-helper')).toHaveText('Write a message to post your moment.');
    // aria-disabled, not `disabled`: the click is delivered and the handler has to refuse it.
    await postButton.click({ force: true });
    await page.waitForTimeout(400);
    expect(postCalls, 'an empty message never reaches the API').toBe(0);

    // A link is stopped by the API, not only by the browser.
    await page.locator('#moment-message').fill('visit example.com right now');
    await expect(postButton).not.toHaveAttribute('aria-disabled', 'true');
    const linkResponsePromise = page.waitForResponse((response) =>
      isMomentPost(response.url(), response.request().method()),
    );
    await postButton.click();
    const linkResponse = await linkResponsePromise;
    expect(linkResponse.status()).toBe(400);
    expect((await linkResponse.json()).code).toBe('LINK_BLOCKED');
    await expect(page.locator('.post-error')).toHaveText('Remove links before posting.');

    // A valid message posts, freezes and stamps.
    const message = `${E2E_MESSAGE_PREFIX}: ${test.info().project.name} golden hour`;
    await page.locator('#moment-message').fill(message);
    await expect(postButton).not.toHaveAttribute('aria-disabled', 'true');
    const postPromise = page.waitForResponse((response) =>
      isMomentPost(response.url(), response.request().method()),
    );
    await postButton.click();
    const postResponse = await postPromise;
    expect(postResponse.status()).toBe(201);
    posted = (await postResponse.json()).moment as PostedMoment;
    // The moment exists now: record its exact id + Storage keys in the run ledger so teardown
    // deletes exactly this row and nothing else.
    trackMoment(posted, `smoke:${test.info().project.name}#4`);
    console.log(`[e2e] posted ${posted.stamp} (${posted.id}, snapshot_t ${posted.raw_inputs.snapshot_t}s)`);
    expect(posted.generator_version).toBe('v1.1.0');
    // v1.1.0 inputs are stored frozen with the record: device type and the dwell timeline.
    expect(['mobile', 'tablet', 'desktop']).toContain(posted.raw_inputs.device_type);
    expect(posted.raw_inputs.dwell_threshold_sec).toBe(20);
    expect(posted.raw_inputs.dwell_sec).toBeGreaterThan(0);

    await expect(page.locator('#posted-heading')).toHaveText('Moment posted.');
    await expect(page.locator('.posted-block .stamp')).toHaveText(posted.stamp);
    const frozen = page.locator('.stage-snapshot');
    await expect(frozen).toBeVisible();
    expect(await frozen.getAttribute('src')).toMatch(/^data:image\/(webp|png);base64,/);
    expect(posted.raw_inputs.snapshot_t).toBeGreaterThanOrEqual(0);

    // /board lists it: stored thumbnail, stamp, message, link and report button.
    await page.goto('/board');
    const card = page.locator(`[data-moment-id="${posted.id}"]`);
    await expect(card).toBeVisible();
    await expect(card.locator('.replay-image')).toHaveAttribute('src', posted.thumbnail_url);
    await expect(card.locator('.stamp')).toHaveText(posted.stamp);
    await expect(card.locator('.card-message')).toHaveText(message);
    await expect(card.locator(`a[href="/m/${posted.id}"]`)).toHaveText('View moment');
    await expect(card.locator('[data-report-trigger]')).toHaveAttribute('aria-label', `Report ${posted.stamp}`);
    await expect(page.locator('h1')).toHaveText('Board');

    // /m/[id] shows the stored snapshot and the eleven read-only rows plus the sound row.
    await page.goto(`/m/${posted.id}`);
    await expect(page.locator('h1')).toHaveText('Posted moment');
    await expect(page.locator('.detail-meta .stamp')).toHaveText(posted.stamp);
    await expect(page.locator('.replay-image')).toHaveAttribute('src', posted.snapshot_url);
    await expect(page.locator('.erow--summary')).toHaveCount(11);
    await expect(page.locator('.erow--summary[data-key="device_type"] .erow-value')).toHaveText(
      /^(Desktop|Mobile|Tablet)$/,
    );
    await expect(page.locator('.erow--sound .erow-value--lane')).toHaveText(
      /^(Soul jazz|Jazz funk|City pop|Mellow groove|Soft house|Boom-bap)$/,
    );
    await expect(page.locator('.erow--sound .sound-contributions li')).toHaveCount(11);
    await expect(page.locator('#what-shaped-heading')).toBeVisible();
    await expect(page.locator('#what-shaped-heading + .world-lead')).toHaveText(
      'Recorded when this moment was posted.',
    );
    await expect(page.locator('.erow--summary[data-key="message"] .erow-value')).toHaveText(message);
    await expect(page.locator('[data-chip="editable"]')).toHaveCount(0);
  });

  // ---------------------------------------------------------------------------------------------
  // 5. ?verifySnapshot=1 → exact palette hash + pixel diff under 2%
  // ---------------------------------------------------------------------------------------------
  test('5. /m/[id]?verifySnapshot=1 reproduces the palette hash and the saved snapshot within 2%', async () => {
    expect(posted, 'test 4 must have posted a moment').not.toBeNull();
    const moment = posted as PostedMoment;

    await page.goto(`/m/${moment.id}?verifySnapshot=1`);
    await page.waitForFunction(
      () => Boolean((window as unknown as { __MOMENT_REPLAY_READY__?: unknown }).__MOMENT_REPLAY_READY__),
      null,
      { timeout: 30000 },
    );

    const ready = await page.evaluate(
      () =>
        (window as unknown as { __MOMENT_REPLAY_READY__?: ReplayReady }).__MOMENT_REPLAY_READY__ as ReplayReady,
    );
    expect(ready.id).toBe(moment.id);
    expect(ready.seed).toBe(moment.seed);
    expect(ready.paletteHash).toBe(moment.palette_hash);
    expect(ready.snapshot_t).toBe(moment.raw_inputs.snapshot_t);
    expect(ready.mode).toBe('verify');

    const debug = await page.evaluate(
      () =>
        (window as unknown as { __MOMENT_DEBUG__?: { paletteHash: string; tSeconds: number } })
          .__MOMENT_DEBUG__,
    );
    expect(debug?.paletteHash).toBe(moment.palette_hash);
    expect(debug?.tSeconds).toBe(moment.raw_inputs.snapshot_t);

    // Compare mode never builds a score controller.
    expect(
      await page.evaluate(
        () => typeof (window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__,
      ),
    ).toBe('undefined');

    const measured = await measureReplayPixelDiff(page, moment.snapshot_url);
    console.log(
      `[e2e] snapshot pixel diff ${(measured.diff * 100).toFixed(3)}% ` +
        `(${measured.width}x${measured.height} canvas vs ${measured.storedWidth}x${measured.storedHeight} saved webp)`,
    );
    expect(measured.width).toBe(800);
    expect(measured.height).toBe(1000);
    expect(measured.storedWidth).toBe(800);
    expect(measured.storedHeight).toBe(1000);
    expect(
      measured.diff,
      `mean absolute pixel diff ${(measured.diff * 100).toFixed(3)}% must stay under 2%`,
    ).toBeLessThan(0.02);
  });

  // ---------------------------------------------------------------------------------------------
  // 6. ?forceReplayError=1 → snapshot stays, 202 POST to /api/errors
  // ---------------------------------------------------------------------------------------------
  test('6. /m/[id]?forceReplayError=1 keeps the saved snapshot visible and files a 202 error report', async () => {
    expect(posted, 'test 4 must have posted a moment').not.toBeNull();
    const moment = posted as PostedMoment;

    const errorResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/errors',
    );
    await page.goto(`/m/${moment.id}?forceReplayError=1`);
    const errorResponse = await errorResponsePromise;
    expect(errorResponse.status()).toBe(202);

    const body = errorResponse.request().postDataJSON() as {
      moment_id: string;
      generator_version: string;
      browser: string;
      error_text: string;
    };
    expect(body.moment_id).toBe(moment.id);
    expect(body.generator_version).toBe(moment.generator_version);
    expect(body.browser.length).toBeGreaterThan(10);
    expect(body.error_text).toContain('forceReplayError');

    // The saved snapshot is still on screen and fully loaded; no canvas ever replaced it.
    const image = page.locator('.replay-image');
    await expect(image).toBeVisible();
    await page.waitForFunction(
      () => {
        const img = document.querySelector('.replay-image') as HTMLImageElement | null;
        return Boolean(img && img.complete && img.naturalWidth > 0);
      },
      null,
      { timeout: 20000 },
    );
    expect(await image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(800);

    const notice = page.locator('[data-replay-notice="unavailable"]');
    await expect(notice.locator('.replay-notice-text')).toHaveText(
      'Live replay unavailable. Showing the saved snapshot.',
    );
    await expect(notice.locator('button')).toHaveText('Try replay again');
    await expect(page.locator('.replay-canvas')).toHaveCount(0);
    // The read-only summary is served from the record, so it is still there.
    await expect(page.locator('.erow--summary')).toHaveCount(11);
  });

  // ---------------------------------------------------------------------------------------------
  // 7. Revisiting `/` → Your moments shows the stored thumbnail, never a live replay
  // ---------------------------------------------------------------------------------------------
  test('7. revisiting / lists the posted moment in Your moments as a stored image with no live replay', async () => {
    expect(posted, 'test 4 must have posted a moment').not.toBeNull();
    const moment = posted as PostedMoment;

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForReveal(page);

    const strip = page.locator('.your-moments');
    await expect(strip).toBeVisible();
    const link = strip.locator(`a[href="/m/${moment.id}"]`);
    await expect(link).toHaveCount(1);

    const thumb = link.locator('img');
    await expect(thumb).toHaveAttribute('src', moment.thumbnail_url);
    // The stored thumbnail comes from the public snapshot bucket of the configured backend
    // (https://<ref>.supabase.co/... on the hosted project; the disposable backend's origin here).
    const bucketPrefix = publicSnapshotUrlPrefix();
    expect(moment.thumbnail_url.startsWith(bucketPrefix), `${moment.thumbnail_url} must be in ${bucketPrefix}`).toBe(true);
    expect(moment.thumbnail_url).toMatch(
      new RegExp(`^${bucketPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${moment.id}/thumb\\.(webp|png)$`),
    );
    await expect(thumb).toHaveAttribute(
      'src',
      new RegExp(`^${bucketPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${moment.id}/thumb\\.(webp|png)$`),
    );
    await expect(link.locator('.ym-stamp')).toHaveText(moment.stamp);
    await expect(strip.locator('img')).toHaveCount(1);

    // No live replay ran for the strip and no score was started by rendering it.
    await expect(strip.locator('canvas')).toHaveCount(0);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __MOMENT_AUDIO__?: { getState(): string } }).__MOMENT_AUDIO__?.getState(),
      ),
    ).toBe('idle');

    // Cumulative run assertions: nothing external, no page errors, and the only failed request
    // was the link the API was asked to reject in test 4.
    expect(probe.dialogs).toEqual([]);
    expect(probe.cdn).toEqual([]);
    expect(probe.external).toEqual([]);
    expect(probe.pageErrors).toEqual([]);
    expect(unexpectedConsoleErrors(probe, [400])).toEqual([]);
    expect(unexpectedBadResponses(probe, [/^400 POST .*\/api\/moments$/])).toEqual([]);
  });

  // ---------------------------------------------------------------------------------------------
  // 8. Tap-to-replay on /m/[id]: live canvas from snapshot_t + the score, then a clean stop
  // ---------------------------------------------------------------------------------------------
  test('8. tapping Play live replay starts the live canvas at the stored snapshot_t with sound, and Stop returns to the saved image', async () => {
    expect(posted, 'test 4 must have posted a moment').not.toBeNull();
    const moment = posted as PostedMoment;

    await page.goto(`/m/${moment.id}`);
    await expect(page.locator('.replay-image')).toHaveAttribute('src', moment.snapshot_url);
    await expect(page.locator('.replay-canvas')).toHaveCount(0);
    const toggle = page.locator('[data-live-replay]');
    await expect(toggle).toHaveText('Play live replay');

    await toggle.click();

    // The gate passes, the canvas mounts and the button flips to Stop.
    await expect(page.locator('.replay-canvas canvas')).toBeVisible({ timeout: 20000 });
    await expect(toggle).toHaveText('Stop live replay');
    await expect(page.locator('.replay-notice')).toHaveCount(0);

    await page.waitForFunction(
      () => Boolean((window as unknown as { __MOMENT_REPLAY_READY__?: unknown }).__MOMENT_REPLAY_READY__),
      null,
      { timeout: 20000 },
    );
    const ready = await page.evaluate(
      () =>
        (window as unknown as { __MOMENT_REPLAY_READY__?: ReplayReady }).__MOMENT_REPLAY_READY__ as ReplayReady,
    );
    expect(ready.mode).toBe('live');
    expect(ready.paletteHash).toBe(moment.palette_hash);
    expect(ready.snapshot_t).toBe(moment.raw_inputs.snapshot_t);

    const size = await page
      .locator('.replay-canvas canvas')
      .evaluate((element) => ({
        width: (element as HTMLCanvasElement).width,
        height: (element as HTMLCanvasElement).height,
      }));
    expect(size).toEqual({ width: 800, height: 1000 });

    // Live time starts at the stored snapshot_t and advances from there.
    const readTime = () =>
      page.evaluate(
        () =>
          (window as unknown as { __MOMENT_DEBUG__?: { tSeconds: number } }).__MOMENT_DEBUG__?.tSeconds ?? -1,
      );
    expect(await readTime()).toBeGreaterThanOrEqual(moment.raw_inputs.snapshot_t);
    await expect.poll(readTime, { timeout: 15000 }).toBeGreaterThan(moment.raw_inputs.snapshot_t);

    // The score started from the tap and is actually sounding.
    await expect
      .poll(
        () =>
          page.evaluate(
            () => (window as unknown as { __MOMENT_AUDIO__?: { getState(): string } }).__MOMENT_AUDIO__?.getState() ?? 'none',
          ),
        { timeout: 20000 },
      )
      .toBe('running');
    await expect
      .poll(
        () =>
          page.evaluate(
            () => (window as unknown as { __MOMENT_AUDIO__?: { getLevel(): number } }).__MOMENT_AUDIO__?.getLevel() ?? 0,
          ),
        { timeout: 20000 },
      )
      .toBeGreaterThan(0.0005);

    // The v1.1.0 score is the vinyl-bar record: it reports the lane it is playing and its drum gate.
    const score = await page.evaluate(() => {
      const audio = (
        window as unknown as { __MOMENT_AUDIO__?: { getLane(): string | null; getDrumsOn(): boolean } }
      ).__MOMENT_AUDIO__;
      return audio ? { lane: audio.getLane(), drumsOn: audio.getDrumsOn() } : null;
    });
    console.log(`[e2e] live replay lane ${score?.lane} drums ${score?.drumsOn}`);
    expect([
      'soul_jazz',
      'jazz_funk',
      'city_pop',
      'mellow_groove',
      'soft_house',
      'boom_bap',
    ]).toContain(score?.lane);
    expect(typeof score?.drumsOn).toBe('boolean');

    // Stop: the canvas goes, the stored image is back, the score controller is released.
    await toggle.click();
    await expect(page.locator('.replay-canvas')).toHaveCount(0);
    await expect(page.locator('.replay-image')).toBeVisible();
    await expect(toggle).toHaveText('Play live replay');
    expect(
      await page.evaluate(
        () => typeof (window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__,
      ),
    ).toBe('undefined');
  });

  // ---------------------------------------------------------------------------------------------
  // 9. Report dialog: intentional activation, Escape, send, confirmation (no counts leaked)
  // ---------------------------------------------------------------------------------------------
  test('9. Report opens a modal, Escape closes it, and sending confirms on the button without exposing counts', async () => {
    expect(posted, 'test 4 must have posted a moment').not.toBeNull();
    const moment = posted as PostedMoment;

    await page.goto(`/m/${moment.id}`);
    const trigger = page.locator('[data-report-trigger]');
    await expect(trigger).toHaveText('Report');
    await expect(trigger).toHaveAttribute('aria-label', `Report ${moment.stamp}`);

    const openDialog = page.locator('dialog.report-dialog[open]');
    await trigger.click();
    await expect(openDialog).toBeVisible();
    await expect(openDialog.locator('#report-title')).toHaveText('Report this moment');
    await expect(openDialog.locator('.report-text')).toHaveText('Tell us what’s wrong with this post.');
    expect(
      await page.evaluate(() => document.activeElement?.textContent?.trim()),
      'Cancel takes the first focus',
    ).toBe('Cancel');

    await page.keyboard.press('Escape');
    await expect(openDialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    await expect(openDialog).toBeVisible();
    await openDialog.locator('textarea.report-reason').fill('e2e report reason');
    const reportResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /^\/api\/moments\/[^/]+\/report$/.test(new URL(response.url()).pathname),
    );
    await openDialog.locator('button.cta').click();
    const reportResponse = await reportResponsePromise;
    expect(reportResponse.status()).toBe(200);
    const payload = (await reportResponse.json()) as { reported?: boolean; hidden?: boolean };
    expect(payload.reported).toBe(true);
    expect(payload.hidden).toBe(false);

    await expect(openDialog).toHaveCount(0);
    await expect(trigger).toHaveText('Reported');
    await expect(trigger).toHaveAttribute('aria-disabled', 'true');
    await expect(trigger).toHaveAttribute('aria-label', `Reported: ${moment.stamp}`);
    await expect(page.locator('dialog.report-dialog[open] .report-error')).toHaveCount(0);

    // One report does not hide the moment: it is still on the board.
    await page.goto('/board');
    await expect(page.locator(`[data-moment-id="${moment.id}"]`)).toHaveCount(1);
  });

  // ---------------------------------------------------------------------------------------------
  // 10. Board card: the thumbnail is the playback toggle, one live graph at a time
  // ---------------------------------------------------------------------------------------------
  test('10. tapping a board card plays that moment live in its card and tapping again stops it', async () => {
    expect(posted, 'test 4 must have posted a moment').not.toBeNull();
    const moment = posted as PostedMoment;

    await page.goto('/board');
    const card = page.locator(`[data-moment-id="${moment.id}"]`);
    await card.scrollIntoViewIfNeeded();
    const toggle = card.locator('[data-replay-toggle]');
    await expect(toggle).toHaveAttribute('aria-label', `Play ${moment.stamp}`);
    await expect(card.locator('[data-replay-caption]')).toHaveText('Play');
    await expect(card.locator('.replay-canvas')).toHaveCount(0);

    await toggle.click();
    await expect(card.locator('.replay-canvas canvas')).toBeVisible({ timeout: 20000 });
    await expect(toggle).toHaveAttribute('aria-label', `Stop replay of ${moment.stamp}`);
    await expect(card.locator('[data-replay-caption]')).toHaveText('Stop replay');
    expect(await page.locator('.replay-canvas canvas').count(), 'one live canvas at most').toBe(1);
    await expect
      .poll(
        () =>
          page.evaluate(
            () => (window as unknown as { __MOMENT_AUDIO__?: { getState(): string } }).__MOMENT_AUDIO__?.getState() ?? 'none',
          ),
        { timeout: 20000 },
      )
      .toBe('running');

    await toggle.click();
    await expect(card.locator('.replay-canvas')).toHaveCount(0);
    await expect(card.locator('[data-replay-caption]')).toHaveText('Play');
    await expect(toggle).toHaveAttribute('aria-label', `Play ${moment.stamp}`);
    await expect(card.locator('.replay-image')).toHaveAttribute('src', moment.thumbnail_url);
  });
});
