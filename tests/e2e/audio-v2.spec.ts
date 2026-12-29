// Moment — sound v2 audio regressions (QA-01 first gesture, QA-02 posted audio freeze) and the
// replay activation / gate contract that surrounds them (M5c review v2).
//
// Every test here reproduces a release-blocking scenario against the production build:
//   1. QA-01 keyboard: the local Tone bundle is held back; the first trusted key is typed while
//      Tone is still loading. The remembered gesture must start the score once Tone lands, with
//      no second gesture and no prompt.
//   2. QA-01 touch: the same with a real touch tap (hasTouch context).
//   3. QA-02: post a non-native-drum lane moment ~1.2 s after the reveal and stay on the posted
//      confirmation past the 20 s dwell threshold. Drums must stay off (the stored dwell_sec says
//      so) and the lane must not move.
//   4. QA-02 race: the same post when the 201 lands after the 20 s threshold (the request is held
//      in the browser route). The confirmation is pinned to the gate captured at the Post click.
//   5. Draft clock: a failed save (aborted request) puts the still-draft moment back on its live
//      dwell clock, so the drums still come in at the threshold.
//   6. Replay: the stored detail replay starts with the stored drum gate and lane, is audible, and
//      stops cleanly.
//   7. Replay activation: the tap is recorded while Tone still loads; stopping before Tone
//      arrives releases the score (nothing starts later); the next tap plays it.
//   8. Pre-hydration gesture: the Next client chunks are held, so the server-rendered message
//      box is the whole page. One trusted key/tap there unlocks an AudioContext inside that event
//      (the inline bootstrap) and the score adopts both once hydration and Tone land — audible
//      with no second gesture. The Tone-delay cases (1, 2, 7) still cover a slow Tone bundle.
//
// The world response is fixture-controlled (`page.route`) so the lane is deterministic: a single
// filled value records no typing intervals, and the fixture values give a non-native-drum lane
// (City pop on desktop, Soul jazz on mobile). Post, detail, board, storage and replay requests are
// real against the configured Supabase test project. Every message starts with `e2e-smoke` so
// `global-teardown.ts` removes the synthetic records; the rate budget is cleared after this spec
// so the later smoke spec still has its own posting budget.

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { buildRecipe } from '../../src/engine/gen-v1.1.js';
import { E2E_MESSAGE_PREFIX, adminClient, resetRunPostBudget, trackMoment } from './db';
import { trackPage, waitForReveal, type PageProbe } from './helpers';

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
    weather_code: number;
    device_type?: string;
    dwell_threshold_sec?: number;
    dwell_sec?: number;
  };
}

interface AudioProbe {
  state: string;
  drumsOn: boolean;
  lane: string | null;
  level: number;
  pending: boolean;
}

const FALLBACK_VIEWPORT = { width: 1280, height: 800 };
const RAIN_AND_WEATHER = {
  temperature_c: 21.5,
  cloud_cover_pct: 30,
  rain_mm: 0.0,
  wind_kph: 9.4,
  wind_dir_deg: 180,
  weather_code: 2,
};

/** A world response whose inputs give a non-native-drum lane in both browser profiles. */
function fixtureWorld(overrides: Record<string, unknown> = {}) {
  return {
    world_inputs: {
      time_of_day: 19.0,
      local_time_label: '19:00',
      tz: 'Asia/Tokyo',
      ...RAIN_AND_WEATHER,
      city: 'Tokyo',
      country: 'JP',
      lat: 35.6762,
      lon: 139.6503,
      moon_phase: 0.51,
      season: 'winter',
      rare_flags: { full_moon: false, local_midnight: false, first_of_utc_day: false, thunderstorm: false },
      utc_day: '2026-12-29',
      generated_at: '2026-12-29T00:00:00.000Z',
      weather_source: 'fixture',
      location_source: 'fixture',
      ...overrides,
    },
    your_moments: [],
  };
}

async function readAudio(page: Page): Promise<AudioProbe | null> {
  return page.evaluate(() => {
    const audio = (
      window as unknown as {
        __MOMENT_AUDIO__?: {
          getState(): string;
          getDrumsOn(): boolean;
          getLane(): string | null;
          getLevel(): number;
          hasPendingIntent?: () => boolean;
        };
      }
    ).__MOMENT_AUDIO__;
    if (!audio) return null;
    return {
      state: audio.getState(),
      drumsOn: audio.getDrumsOn(),
      lane: audio.getLane(),
      level: audio.getLevel(),
      pending: audio.hasPendingIntent ? audio.hasPendingIntent() : false,
    };
  });
}

const readState = async (page: Page): Promise<string> => (await readAudio(page))?.state ?? 'none';
const readLevel = async (page: Page): Promise<number> => (await readAudio(page))?.level ?? 0;

async function newContext(browser: Browser, testInfo: { project: { use: { viewport?: unknown; baseURL?: unknown } } }, touch = false) {
  const viewport = (testInfo.project.use.viewport as { width: number; height: number } | undefined) ?? FALLBACK_VIEWPORT;
  const baseURL = testInfo.project.use.baseURL as string | undefined;
  return browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    baseURL,
    ...(touch ? { hasTouch: true } : {}),
  });
}

/** Hold `/vendor/Tone.js` until the returned release function is called (models slow Tone). */
async function holdTone(page: Page): Promise<{ arrived: Promise<void>; release: () => void }> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/vendor/Tone.js', async (route) => {
    await gate;
    await route.continue();
  });
  return { arrived: page.waitForRequest('**/vendor/Tone.js', { timeout: 15000 }).then(() => undefined), release };
}

/**
 * Hold every Next client chunk until the returned release function is called (models a slow
 * bundle download: the server HTML, its CSS and its inline scripts are all the page has).
 */
async function holdClientChunks(page: Page): Promise<{ arrived: Promise<void>; release: () => void }> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let sawRequest!: () => void;
  const arrived = new Promise<void>((resolve) => {
    sawRequest = resolve;
  });
  await page.route(
    (url) => url.pathname.startsWith('/_next/static/') && url.pathname.endsWith('.js'),
    async (route) => {
      sawRequest();
      await gate;
      await route.continue();
    },
  );
  return { arrived, release };
}

interface EarlyGestureProbe {
  kind: string;
  at: number;
  error: string;
  contextState: string | null;
}

/** The inline bootstrap's record, read live (the context's own state, not a cached copy). */
async function readEarlyGesture(page: Page): Promise<EarlyGestureProbe | null> {
  return page.evaluate(() => {
    const early = (
      window as unknown as {
        __MOMENT_FIRST_GESTURE__?: {
          kind: string;
          at: number;
          error: string;
          contextState: string;
          context: { state: string } | null;
        };
      }
    ).__MOMENT_FIRST_GESTURE__;
    if (!early) return null;
    return {
      kind: early.kind,
      at: early.at,
      error: early.error,
      contextState: early.context ? early.context.state : early.contextState || null,
    };
  });
}

/** Every trusted gesture the page received, logged by an init script before any page script. */
async function readGestures(page: Page): Promise<{ type: string; trusted: boolean }[]> {
  return page.evaluate(
    () => (window as unknown as { __E2E_GESTURES__?: { type: string; trusted: boolean }[] }).__E2E_GESTURES__ ?? [],
  );
}

test.describe.serial('Sound v2 audio regressions', () => {
  let postedMoment: PostedMoment | null = null;

  test.afterAll(async () => {
    // Hand the posting budget back to the later specs: empties the run's OWN rate buckets only
    // (never another bucket; the run salt makes them unique to this run).
    try {
      await resetRunPostBudget(adminClient());
    } catch {
      // A cleanup miss must not fail the audio assertions; global-teardown still cleans rows.
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 1. QA-01 — keyboard: one real key while Tone loads still starts the score
  // ---------------------------------------------------------------------------------------------
  test('1. a first trusted key typed while Tone loads starts the score once Tone arrives', async ({ browser }, testInfo) => {
    const context: BrowserContext = await newContext(browser, testInfo);
    const page = await context.newPage();
    const probe: PageProbe = trackPage(page);
    try {
      const tone = await holdTone(page);
      await page.goto('/?city=Tokyo&clock=19.0', { waitUntil: 'domcontentloaded' });
      const box = page.locator('#moment-message');
      await expect(box).toBeVisible();
      await tone.arrived;
      expect(
        await page.evaluate(() => typeof (window as unknown as { Tone?: unknown }).Tone),
        'Tone must not be ready at the gesture',
      ).toBe('undefined');

      // Frame 0 accepts input before art and Tone: focus is not a gesture, the key is.
      await box.focus();
      await page.keyboard.press('h');
      await expect(box).toHaveValue('h');
      const atGesture = await readAudio(page);
      expect(atGesture?.state, 'the gesture is remembered, not dropped').toBe('waiting');
      expect(atGesture?.pending).toBe(true);

      // Tone was held for 2 s after the gesture; then it lands and the score starts by itself.
      await page.waitForTimeout(2000);
      tone.release();
      await page.waitForFunction(() => typeof (window as unknown as { Tone?: unknown }).Tone !== 'undefined', null, {
        timeout: 15000,
      });
      await waitForReveal(page);
      await expect.poll(() => readState(page), { timeout: 15000 }).toBe('running');
      await expect.poll(() => readLevel(page), { timeout: 15000 }).toBeGreaterThan(0.0005);
      const ready = await readAudio(page);
      expect(ready?.lane, 'the vinyl-bar score reports its lane').toBeTruthy();
      expect(ready?.pending).toBe(false);

      // No second input was given, no prompt appeared, and the early text was kept.
      await expect(box).toHaveValue('h');
      expect(probe.dialogs, 'no autoplay or permission prompt may appear').toEqual([]);
      expect(probe.pageErrors).toEqual([]);
      console.log('[audio-v2] keyboard first gesture', JSON.stringify(ready));
    } finally {
      await context.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 2. QA-01 — touch: one real tap while Tone loads still starts the score
  // ---------------------------------------------------------------------------------------------
  test('2. a first trusted touch while Tone loads starts the score once Tone arrives', async ({ browser }, testInfo) => {
    const context: BrowserContext = await newContext(browser, testInfo, true);
    const page = await context.newPage();
    const probe: PageProbe = trackPage(page);
    try {
      const tone = await holdTone(page);
      await page.goto('/?city=Tokyo&clock=19.0', { waitUntil: 'domcontentloaded' });
      const box = page.locator('#moment-message');
      await expect(box).toBeVisible();
      await tone.arrived;
      expect(await page.evaluate(() => typeof (window as unknown as { Tone?: unknown }).Tone)).toBe('undefined');

      const bounds = await box.boundingBox();
      expect(bounds, 'the message box has a box to tap').not.toBeNull();
      await page.touchscreen.tap(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
      const atGesture = await readAudio(page);
      expect(atGesture?.state, 'the touch is remembered, not dropped').toBe('waiting');
      expect(atGesture?.pending).toBe(true);

      await page.waitForTimeout(2000);
      tone.release();
      await page.waitForFunction(() => typeof (window as unknown as { Tone?: unknown }).Tone !== 'undefined', null, {
        timeout: 15000,
      });
      await waitForReveal(page);
      await expect.poll(() => readState(page), { timeout: 15000 }).toBe('running');
      await expect.poll(() => readLevel(page), { timeout: 15000 }).toBeGreaterThan(0.0005);
      const ready = await readAudio(page);
      expect(ready?.pending).toBe(false);
      expect(probe.dialogs).toEqual([]);
      expect(probe.pageErrors).toEqual([]);
      console.log(`[audio-v2] touch first gesture: lane ${ready?.lane}, RMS ${ready?.level.toFixed(3)}`);
    } finally {
      await context.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 3. QA-02 — posted confirmation stays at the stored drum gate past the 20 s threshold
  // ---------------------------------------------------------------------------------------------
  test('3. a posted non-native-drum moment keeps its stored gate and lane past the 20 s threshold', async ({
    browser,
  }, testInfo) => {
    const context: BrowserContext = await newContext(browser, testInfo);
    const page = await context.newPage();
    const probe: PageProbe = trackPage(page);
    try {
      await page.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await waitForReveal(page);
      const revealedAt = Date.now();

      // One filled value records no typing intervals, so the lane is the same on every run.
      const message = `${E2E_MESSAGE_PREFIX}: audio-v2 post ${testInfo.project.name}`;
      await page.locator('#moment-message').click(); // trusted gesture: starts the score
      await page.locator('#moment-message').fill(message);
      await expect(page.locator('#message-counter')).toHaveText(`${[...message].length}/140`);

      const postPromise = page.waitForResponse(
        (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/moments',
      );
      await page.locator('.post-block .cta').click();
      const response = await postPromise;
      expect(response.status()).toBe(201);
      postedMoment = ((await response.json()) as { moment: PostedMoment }).moment;
      trackMoment(postedMoment, `audio-v2:${testInfo.project.name}#3`);
      const posted = postedMoment;
      console.log(`[audio-v2] posted ${posted.stamp} (${posted.id}) at dwell ${posted.raw_inputs.dwell_sec}s`);

      expect(posted.generator_version).toBe('v1.1.0');
      expect(posted.raw_inputs.dwell_threshold_sec).toBe(20);
      expect(posted.raw_inputs.dwell_sec).toBeGreaterThan(0);
      expect(posted.raw_inputs.dwell_sec, 'posted well before the 20 s threshold').toBeLessThan(10);
      const storedRecipe = buildRecipe(posted.raw_inputs);
      expect(storedRecipe.sound.dwell.drumsNative, 'the fixture keeps a non-native-drum lane').toBe(false);
      expect(storedRecipe.sound.dwell.drumsOn, 'the stored gate is closed').toBe(false);

      await expect(page.locator('#posted-heading')).toHaveText('Moment posted.');
      await expect.poll(() => readState(page), { timeout: 15000 }).toBe('running');
      const confirmed = await readAudio(page);
      expect(confirmed?.drumsOn, 'the confirmation plays the stored gate (off)').toBe(false);
      expect(confirmed?.lane).toBe(storedRecipe.sound.lane);

      // Remain on the posted confirmation past the 20 s dwell threshold.
      await page.waitForTimeout(Math.max(0, revealedAt + 21_000 - Date.now()));
      const after = await readAudio(page);
      console.log(`[audio-v2] confirmation at ${((Date.now() - revealedAt) / 1000).toFixed(1)}s: drums ${after?.drumsOn}, lane ${after?.lane}, RMS ${after?.level.toFixed(3)}`);
      expect(after?.state, 'the confirmation keeps playing').toBe('running');
      expect(after?.drumsOn, 'the live dwell timer must not add drums to the saved confirmation').toBe(false);
      expect(after?.lane, 'the lane never moves at the threshold').toBe(storedRecipe.sound.lane);
      expect(after?.level, 'the score is still sounding').toBeGreaterThan(0.0005);
      await expect(page.locator('p.visually-hidden[role="status"]')).not.toContainText('Drums are in');

      // The frozen record did not move.
      const stored = (await (await page.request.get(`/api/moments/${posted.id}`)).json()) as { moment: PostedMoment };
      expect(JSON.stringify(stored.moment.raw_inputs)).toBe(JSON.stringify(posted.raw_inputs));
      expect(stored.moment.seed).toBe(posted.seed);
      expect(probe.pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 4. QA-02 — race: the 201 lands after the 20 s threshold
  // ---------------------------------------------------------------------------------------------
  test('4. a 201 that lands after the 20 s threshold pins the confirmation to the stored gate', async ({
    browser,
  }, testInfo) => {
    const context: BrowserContext = await newContext(browser, testInfo);
    const page = await context.newPage();
    try {
      await page.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await waitForReveal(page);
      const revealedAt = Date.now();

      // Hold the browser-facing 201 until after the 20 s threshold, while the server stores the
      // moment at click time (dwell_sec ~1 s).
      let holdUntil = 0;
      await page.route(
        (url) => new URL(url).pathname === '/api/moments',
        async (route) => {
          if (route.request().method() !== 'POST') {
            await route.continue();
            return;
          }
          const response = await route.fetch();
          const body = await response.text();
          await new Promise((resolve) => setTimeout(resolve, Math.max(0, holdUntil - Date.now())));
          await route.fulfill({ status: response.status(), headers: response.headers(), body });
        },
      );

      const message = `${E2E_MESSAGE_PREFIX}: audio-v2 post ${testInfo.project.name}`;
      await page.locator('#moment-message').click();
      await page.locator('#moment-message').fill(message);
      const postPromise = page.waitForResponse(
        (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/moments',
      );
      holdUntil = revealedAt + 20_800;
      await page.locator('.post-block .cta').click();
      const response = await postPromise;
      const responseAt = Date.now();
      expect(response.status()).toBe(201);
      expect(responseAt - revealedAt, 'the 201 really landed after the threshold').toBeGreaterThan(20_000);
      const posted = ((await response.json()) as { moment: PostedMoment }).moment;
      trackMoment(posted, `audio-v2:${testInfo.project.name}#4`);
      expect(posted.raw_inputs.dwell_sec, 'the stored dwell is the click time, not the response time').toBeLessThan(10);
      const storedRecipe = buildRecipe(posted.raw_inputs);
      expect(storedRecipe.sound.dwell.drumsOn).toBe(false);

      await expect(page.locator('#posted-heading')).toHaveText('Moment posted.');
      await expect.poll(() => readState(page), { timeout: 15000 }).toBe('running');
      const confirmed = await readAudio(page);
      expect(confirmed?.drumsOn, 'a late 201 must not bring drums the record does not have').toBe(false);
      expect(confirmed?.lane).toBe(storedRecipe.sound.lane);
      expect(await readLevel(page)).toBeGreaterThan(0.0005);
      // And it stays that way.
      await page.waitForTimeout(1500);
      expect((await readAudio(page))?.drumsOn).toBe(false);
      await expect(page.locator('p.visually-hidden[role="status"]')).toHaveText('Moment posted.');
    } finally {
      await context.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 5. Draft clock — a failed save restores the live dwell timer
  // ---------------------------------------------------------------------------------------------
  test('5. a failed save puts the still-draft moment back on its live dwell clock', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'one 20 s draft-clock wait per suite run');
    const context: BrowserContext = await newContext(browser, testInfo);
    const page = await context.newPage();
    try {
      await page.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
      await page.route(
        (url) => new URL(url).pathname === '/api/moments',
        (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()),
      );
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await waitForReveal(page);
      const revealedAt = Date.now();

      const message = `${E2E_MESSAGE_PREFIX}: audio-v2 draft`;
      await page.locator('#moment-message').click();
      await page.locator('#moment-message').fill(message);
      await page.locator('.post-block .cta').click();
      await expect(page.locator('.post-error')).toHaveText('Your moment wasn’t posted. Try again.');
      // The click stopped the draft timer; the failed save must have re-armed it.
      const failedAt = await readAudio(page);
      expect(failedAt?.drumsOn, 'drums are still off right after the failed save').toBe(false);
      await expect
        .poll(async () => (await readAudio(page))?.drumsOn ?? false, { timeout: 25_000 })
        .toBe(true);
      expect(Date.now() - revealedAt, 'the draft drums came in at the dwell threshold').toBeGreaterThan(19_000);
      // Still a draft: nothing was posted.
      await expect(page.locator('#posted-heading')).toHaveCount(0);
      await expect(page.locator('.stage-snapshot')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 6. Replay — stored gate, lane and sound; stop returns to the snapshot
  // ---------------------------------------------------------------------------------------------
  test('6. the stored detail replay starts with the stored drum gate and lane, sounds, and stops cleanly', async ({
    browser,
  }, testInfo) => {
    expect(postedMoment, 'test 3 must have posted a moment').not.toBeNull();
    const moment = postedMoment as PostedMoment;
    const storedRecipe = buildRecipe(moment.raw_inputs);
    const context: BrowserContext = await newContext(browser, testInfo);
    const page = await context.newPage();
    try {
      await page.goto(`/m/${moment.id}`);
      await expect(page.locator('.replay-image')).toHaveAttribute('src', moment.snapshot_url);
      const toggle = page.locator('[data-live-replay]');
      await toggle.click();
      await expect(page.locator('.replay-canvas canvas')).toBeVisible({ timeout: 20000 });
      await expect.poll(() => readState(page), { timeout: 20000 }).toBe('running');
      await expect.poll(() => readLevel(page), { timeout: 20000 }).toBeGreaterThan(0.0005);
      const score = await readAudio(page);
      console.log(`[audio-v2] replay: lane ${score?.lane}, drums ${score?.drumsOn}`);
      expect(score?.lane, 'the replay plays the stored lane').toBe(storedRecipe.sound.lane);
      expect(score?.drumsOn, 'the replay starts with the stored gate (off)').toBe(false);
      expect(storedRecipe.sound.dwell.drumsOn).toBe(false);

      await toggle.click();
      await expect(page.locator('.replay-canvas')).toHaveCount(0);
      await expect(page.locator('.replay-image')).toBeVisible();
      expect(
        await page.evaluate(() => typeof (window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__),
      ).toBe('undefined');
    } finally {
      await context.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 7. Replay activation — remembered while Tone loads; Stop releases it
  // ---------------------------------------------------------------------------------------------
  test('7. a replay tap is recorded while Tone loads, Stop releases it, and the next tap plays', async ({
    browser,
  }, testInfo) => {
    expect(postedMoment, 'test 3 must have posted a moment').not.toBeNull();
    const moment = postedMoment as PostedMoment;
    const storedRecipe = buildRecipe(moment.raw_inputs);
    const context: BrowserContext = await newContext(browser, testInfo);
    const page = await context.newPage();
    try {
      const tone = await holdTone(page);
      await page.goto(`/m/${moment.id}`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.replay-image')).toBeVisible();
      await tone.arrived;
      expect(await page.evaluate(() => typeof (window as unknown as { Tone?: unknown }).Tone)).toBe('undefined');

      // A script-dispatched click on the replay control is not a gesture: it must not prime a
      // score, flip the control, or leave audio state behind (the activation names no event).
      const toggle = page.locator('[data-live-replay]');
      await toggle.evaluate((element) => (element as HTMLElement).click());
      await page.waitForTimeout(300);
      await expect(toggle, 'an untrusted click changes no control state').toHaveText('Play live replay');
      expect(
        await page.evaluate(() => typeof (window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__),
        'an untrusted click must not create or prime a score',
      ).toBe('undefined');
      await expect(page.locator('.replay-notice')).toHaveCount(0);

      // Tap Play live replay while Tone is still loading: the tap's activation is remembered
      // synchronously, before the snapshot gate and the Tone wait finish, so the deferred start
      // needs no second tap. (p5 itself waits for the window load event, which this pending
      // script holds, so the canvas is not asserted until Tone is released.)
      await toggle.click();
      await expect(toggle).toHaveText('Stop live replay');
      await expect.poll(() => readState(page), { timeout: 5000 }).toBe('waiting');
      const waiting = await readAudio(page);
      expect(waiting?.pending, 'the tap activation is remembered while Tone loads').toBe(true);

      // Stop before Tone arrives: the primed score is released and nothing starts later.
      await toggle.click();
      await expect(toggle).toHaveText('Play live replay');
      await expect(page.locator('.replay-canvas')).toHaveCount(0);
      await expect(page.locator('.replay-image')).toBeVisible();
      tone.release();
      await page.waitForFunction(() => typeof (window as unknown as { Tone?: unknown }).Tone !== 'undefined', null, {
        timeout: 15000,
      });
      await page.waitForTimeout(800);
      expect(
        await page.evaluate(() => typeof (window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__),
        'a cancelled replay leaves no score behind',
      ).toBe('undefined');
      await expect(page.locator('.replay-notice')).toHaveCount(0);
      expect(await page.evaluate(() => document.querySelectorAll('canvas').length)).toBe(0);

      // A fresh tap now plays the stored score.
      await toggle.click();
      await expect(page.locator('.replay-canvas canvas')).toBeVisible({ timeout: 20000 });
      await expect.poll(() => readState(page), { timeout: 20000 }).toBe('running');
      await expect.poll(() => readLevel(page), { timeout: 20000 }).toBeGreaterThan(0.0005);
      const score = await readAudio(page);
      expect(score?.lane).toBe(storedRecipe.sound.lane);
      expect(score?.drumsOn).toBe(false);
      await toggle.click();
      await expect(page.locator('.replay-canvas')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 8. Pre-hydration gesture — the first real gesture on the SSR field, before any client chunk
  // ---------------------------------------------------------------------------------------------
  test('8. a first trusted gesture on the server-rendered message box starts the score with no second gesture', async ({
    browser,
  }, testInfo) => {
    const touch = testInfo.project.name === 'mobile';
    const context: BrowserContext = await newContext(browser, testInfo, touch);
    const page = await context.newPage();
    const probe: PageProbe = trackPage(page);
    try {
      // The real page: the server-rendered textarea is on screen while the client bundle is held.
      await page.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
      await page.addInitScript(() => {
        const log: { type: string; trusted: boolean }[] = [];
        (window as unknown as { __E2E_GESTURES__?: typeof log }).__E2E_GESTURES__ = log;
        for (const type of ['keydown', 'pointerdown', 'touchend']) {
          window.addEventListener(type, (event) => log.push({ type, trusted: event.isTrusted }), true);
        }
      });
      const chunks = await holdClientChunks(page);
      const tone = await holdTone(page);
      await page.goto('/', { waitUntil: 'commit' });

      const box = page.locator('#moment-message');
      await expect(box).toBeVisible();
      await chunks.arrived;
      const pre = await page.evaluate(() => {
        const win = window as unknown as { __MOMENT_AUDIO__?: unknown; Tone?: unknown };
        return { controller: typeof win.__MOMENT_AUDIO__, tone: typeof win.Tone };
      });
      expect(pre, 'the gesture lands before hydration and before Tone').toEqual({
        controller: 'undefined',
        tone: 'undefined',
      });

      // Exactly one trusted gesture on the visible field. Typing counts; focus alone does not.
      if (touch) {
        const bounds = await box.boundingBox();
        expect(bounds, 'the message box has a box to tap').not.toBeNull();
        await page.touchscreen.tap(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
      } else {
        await box.focus();
        await page.keyboard.press('h');
      }

      // The inline bootstrap shipped with the HTML (not a chunk), so it already recorded the
      // gesture and unlocked an AudioContext inside the event.
      const early = await readEarlyGesture(page);
      expect(early, 'the HTML bootstrap recorded the gesture').not.toBeNull();
      expect(early!.at, 'the gesture has a timestamp').toBeGreaterThan(0);
      expect(early!.error, 'unlocking the context inside the gesture raised nothing').toBe('');
      await expect
        .poll(async () => (await readEarlyGesture(page))?.contextState, { timeout: 5000 })
        .toBe('running');
      const atGesture = await readGestures(page);
      expect(atGesture.length, 'a real gesture reached the page').toBeGreaterThan(0);
      expect(atGesture.every((entry) => entry.trusted), 'only trusted events were logged').toBe(true);
      if (!touch) await expect(box).toHaveValue('h');

      // Hydration lands, and Tone is held after it: the one gesture must survive both waits.
      chunks.release();
      await tone.arrived;
      expect(
        await page.evaluate(() => typeof (window as unknown as { Tone?: unknown }).Tone),
        'Tone is still loading after hydration',
      ).toBe('undefined');
      await page.waitForTimeout(1500);
      tone.release();
      await page.waitForFunction(() => typeof (window as unknown as { Tone?: unknown }).Tone !== 'undefined', null, {
        timeout: 15000,
      });
      await waitForReveal(page);

      await expect.poll(() => readState(page), { timeout: 15000 }).toBe('running');
      await expect.poll(() => readLevel(page), { timeout: 15000 }).toBeGreaterThan(0.0005);
      const ready = await readAudio(page);
      expect(ready?.pending, 'the remembered intent is spent once the score starts').toBe(false);
      expect(ready?.lane).toBeTruthy();
      const activation = await page.evaluate(() =>
        (
          window as unknown as {
            __MOMENT_AUDIO__?: {
              getActivation?: () => {
                early: boolean;
                kind: string | null;
                contextAdopted: boolean;
                contextState: string | null;
              };
            };
          }
        ).__MOMENT_AUDIO__?.getActivation?.(),
      );
      expect(activation?.early, 'the pre-hydration gesture is what started the score').toBe(true);
      expect(activation?.contextAdopted, 'Tone plays in the context that gesture unlocked').toBe(true);
      expect(activation?.contextState).toBe('running');

      // No second gesture, no prompt, and the early text is still in the box.
      expect(await readGestures(page), 'no gesture was given after the first one').toEqual(atGesture);
      if (!touch) await expect(box).toHaveValue('h');
      expect(probe.dialogs, 'no autoplay or permission prompt may appear').toEqual([]);
      expect(probe.pageErrors).toEqual([]);
      console.log(
        `[audio-v2] pre-hydration ${touch ? 'touch' : 'keyboard'} (${early!.kind}): ${ready?.state}, RMS ${ready?.level.toFixed(3)}`,
      );
    } finally {
      await context.close();
    }
  });
});
