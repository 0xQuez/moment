// Moment — the published audio diagnostics handle is read-only (review t_96f4ee47 → t_be5b6ae8).
//
// `window.__MOMENT_AUDIO__` is how the headless checks read a score's state and RMS level. It
// must never be the score controller: both controllers carry `startFromGesture()`,
// `attachGestureUnlock()`, `notifyToneReady()`, `holdSilent()`, `updateRecipe()`, `setMuted()`,
// `setDrumsOn()` / `freezeDrums()` / `resetDrumsGate()` and `dispose()`. Publishing a controller
// let any same-origin script start the score with no user gesture, release the replay's silent
// gate before the snapshot gate had passed, mute it, feed it a recipe or tear its graph down —
// three production sites did exactly that (`src/app/page.tsx`, and both score-creation paths in
// `src/components/ReplayPlayer.tsx`). Every site now publishes the frozen getter-only facade from
// `src/audio/diagnostics.js`.
//
// Two contracts, both against the production build:
//   1. `/`: the handle exists before Tone, after Tone and after a trusted gesture, and every time
//      it exposes the observational getters only — exact key list, frozen, no mutator. A
//      script-dispatched keydown/pointerdown (dispatched by a page timer, with no Playwright
//      `evaluate` in the observation window — evaluate grants Chromium user activation and would
//      mask the negative) leaves state `idle`, no pending intent and RMS exactly 0.
//   2. Replay on a pinned v1.0.0 record: the handle of a primed score (the tap) and of a retried
//      score (after a snapshot-gate failure and `Try replay again`) is the same read-only facade
//      for the cathedral controller (`getState`, `getLevel` only). The gated score is silent, the
//      gate alone lets it sound (nothing on the handle can), and Stop removes the handle.
//
// No backend rows are written here: `/` is fixture-routed (`/api/world`) and the replay reads the
// pinned v1.0.0 fixtures the isolated backend seeds (the snapshot itself is served by the route).

import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { APP_URL } from './app-url';
import { readLegacyFixtures, trackReplayError } from './db';
import { trackPage, type PageProbe } from './helpers';

const SAMPLE_PREFIX = '[audio-diagnostics-sample] ';
const DESKTOP_VIEWPORT = { width: 1280, height: 800 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The complete surface a vinyl-bar (v1.1.0) handle may carry. */
const VINYL_BAR_GETTERS = [
  'getActivation',
  'getDrumsOn',
  'getLane',
  'getLevel',
  'getRumbleLevel',
  'getState',
  'hasPendingIntent',
];

/** The complete surface a cathedral (v1.0.0) handle may carry. */
const CATHEDRAL_GETTERS = ['getLevel', 'getState'];

/** Everything the controller exposes that starts, gates, mutes, re-feeds or disposes the score. */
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

const NOT_PUBLISHED: Record<string, string> = Object.fromEntries(CONTROLLER_MUTATORS.map((name) => [name, 'undefined']));

interface HandleSurface {
  keys: string[];
  frozen: boolean;
  mutators: Record<string, string>;
}

interface DiagSample {
  at: number;
  shown: boolean;
  revealed: boolean;
  tone: string;
  controller: string;
  surface: HandleSurface | null;
  state: string;
  pending: boolean | null;
  rms: number | null;
  gestures: { type: string; trusted: boolean }[];
  synthetic: { at: number; state: string; pending: boolean | null; rms: number | null } | null;
}

function fixtureWorld() {
  return {
    world_inputs: {
      time_of_day: 19.0,
      local_time_label: '19:00',
      tz: 'Asia/Tokyo',
      temperature_c: 21.5,
      cloud_cover_pct: 30,
      rain_mm: 0.0,
      wind_kph: 9.4,
      wind_dir_deg: 180,
      weather_code: 2,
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
    },
    your_moments: [],
  };
}

/** Wait (Node-side) for a page console sample that satisfies `predicate`. */
async function waitForSample<T>(
  readings: T[],
  predicate: (sample: T) => boolean,
  ms: number,
  label: string,
): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const last = readings.at(-1);
    if (last && predicate(last)) return last;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${label}; last=${JSON.stringify(readings.at(-1))}`);
}

function collectSamples(page: Page, readings: DiagSample[]): void {
  page.on('console', (message) => {
    const text = message.text();
    if (!text.startsWith(SAMPLE_PREFIX)) return;
    try {
      readings.push(JSON.parse(text.slice(SAMPLE_PREFIX.length)) as DiagSample);
    } catch {
      // A malformed sample line cannot satisfy any assertion.
    }
  });
}

/** Hold `/vendor/Tone.js` until the returned release function is called. */
async function holdTone(page: Page): Promise<{ arrived: Promise<void>; release: () => void }> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/vendor/Tone.js', async (route) => {
    await gate;
    try {
      await route.continue();
    } catch {
      // The context closed before the release.
    }
  });
  return { arrived: page.waitForRequest('**/vendor/Tone.js', { timeout: 15000 }).then(() => undefined), release };
}

/** Read the published handle from Node (surface + state). Only for checks with no negative claim. */
async function readHandle(page: Page): Promise<{
  state: string;
  pending: boolean | null;
  level: number;
  lane: string | null;
  surface: HandleSurface;
} | null> {
  return page.evaluate(() => {
    const audio = (window as unknown as { __MOMENT_AUDIO__?: Record<string, unknown> }).__MOMENT_AUDIO__;
    if (!audio) return null;
    const call = (name: string): unknown => (typeof audio[name] === 'function' ? (audio[name] as () => unknown).call(audio) : undefined);
    const keys = Object.keys(audio).sort();
    const mutators: Record<string, string> = {};
    for (const name of [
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
    ]) {
      mutators[name] = typeof audio[name];
    }
    return {
      state: String(call('getState') ?? 'none'),
      pending: typeof call('hasPendingIntent') === 'boolean' ? (call('hasPendingIntent') as boolean) : null,
      level: Number(call('getLevel') ?? 0),
      lane: typeof call('getLane') === 'string' ? (call('getLane') as string) : null,
      surface: { keys, frozen: Object.isFrozen(audio), mutators },
    };
  });
}

test.describe('Read-only browser audio diagnostics', () => {
  // ---------------------------------------------------------------------------------------------
  // 1. `/` — the handle is the frozen getter-only facade before Tone, after Tone and when running
  // ---------------------------------------------------------------------------------------------
  test('1. the homepage handle exposes observational getters only, and stays idle on script-dispatched input', async (
    { browser },
    testInfo,
  ) => {
    test.skip(testInfo.project.name !== 'desktop', 'runs once from the desktop project');
    const scenarios: { name: string; type: 'keydown' | 'pointerdown'; tone: 'held' | 'ready' }[] = [
      { name: 'before-tone-keydown', type: 'keydown', tone: 'held' },
      { name: 'after-tone-pointerdown', type: 'pointerdown', tone: 'ready' },
    ];
    const expectedSurface: HandleSurface = { keys: VINYL_BAR_GETTERS, frozen: true, mutators: NOT_PUBLISHED };

    for (const scenario of scenarios) {
      const context: BrowserContext = await browser.newContext({
        viewport: DESKTOP_VIEWPORT,
        deviceScaleFactor: 1,
        baseURL: APP_URL,
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      const probe: PageProbe = trackPage(page);
      const readings: DiagSample[] = [];
      collectSamples(page, readings);
      let releaseTone: (() => void) | null = null;
      try {
        await page.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
        // Everything diagnostic lives in this page timer: it samples the handle and dispatches the
        // untrusted event itself once the hydrated, revealed page is ready. No Playwright
        // evaluate runs in the observation window (it would grant Chromium user activation).
        await page.addInitScript(
          ({ prefix, type, toneMode }) => {
            interface SampleGesture {
              type: string;
              trusted: boolean;
            }
            interface SampleHost {
              __MOMENT_AUDIO__?: Record<string, unknown>;
              __MOMENT_DEBUG__?: unknown;
              Tone?: unknown;
            }
            const w = window as unknown as SampleHost;
            const mutators = [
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
            const gestures: SampleGesture[] = [];
            let dispatched = false;
            let synthetic: { at: number; state: string; pending: boolean | null; rms: number | null } | null = null;
            for (const eventType of ['keydown', 'pointerdown']) {
              window.addEventListener(eventType, (event) => gestures.push({ type: eventType, trusted: event.isTrusted }), true);
            }
            const surfaceOf = (handle: Record<string, unknown> | undefined) => {
              if (!handle) return null;
              const exposed: Record<string, string> = {};
              for (const name of mutators) exposed[name] = typeof handle[name];
              return { keys: Object.keys(handle).sort(), frozen: Object.isFrozen(handle), mutators: exposed };
            };
            window.setInterval(() => {
              const box = document.querySelector('#moment-message') as HTMLTextAreaElement | null;
              const audio = w.__MOMENT_AUDIO__;
              const rect = box ? box.getBoundingClientRect() : null;
              const shown = Boolean(
                box && rect && rect.width > 0 && rect.height > 0 && window.getComputedStyle(box).visibility === 'visible',
              );
              const revealed =
                document.querySelector('.stage')?.getAttribute('data-stage') === '3' && Boolean(w.__MOMENT_DEBUG__);
              const toneReady = typeof w.Tone !== 'undefined';
              const read = (name: string): unknown =>
                audio && typeof audio[name] === 'function' ? (audio[name] as () => unknown).call(audio) : undefined;
              if (!dispatched && shown && revealed && audio && (toneMode === 'held' ? !toneReady : toneReady)) {
                dispatched = true;
                synthetic = {
                  at: Date.now(),
                  state: String(read('getState') ?? 'none'),
                  pending: typeof read('hasPendingIntent') === 'boolean' ? (read('hasPendingIntent') as boolean) : null,
                  rms: Number(read('getLevel') ?? 0),
                };
                if (type === 'keydown') {
                  box!.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true, cancelable: true }));
                } else {
                  box!.dispatchEvent(
                    new PointerEvent('pointerdown', {
                      pointerType: 'mouse',
                      isPrimary: true,
                      button: 0,
                      buttons: 1,
                      bubbles: true,
                      cancelable: true,
                    }),
                  );
                }
              }
              console.log(
                prefix +
                  JSON.stringify({
                    at: Date.now(),
                    shown,
                    revealed,
                    tone: typeof w.Tone,
                    controller: typeof audio,
                    surface: surfaceOf(audio),
                    state: String(read('getState') ?? 'none'),
                    pending: typeof read('hasPendingIntent') === 'boolean' ? (read('hasPendingIntent') as boolean) : null,
                    rms: Number(read('getLevel') ?? 0),
                    gestures: gestures.slice(),
                    synthetic,
                  }),
              );
            }, 40);
          },
          { prefix: SAMPLE_PREFIX, type: scenario.type, toneMode: scenario.tone },
        );

        let tone: { arrived: Promise<void>; release: () => void } | null = null;
        if (scenario.tone === 'held') {
          tone = await holdTone(page);
          releaseTone = tone.release;
        }
        await page.goto('/', { waitUntil: 'commit' });

        const baseline = await waitForSample(
          readings,
          (sample) =>
            sample.synthetic === null &&
            sample.controller === 'object' &&
            sample.shown &&
            (scenario.tone === 'held' ? sample.tone === 'undefined' : sample.tone === 'object'),
          20000,
          `${scenario.name}: hydrated before the event`,
        );
        expect(baseline.surface, `${scenario.name}: the published handle is the read-only facade`).toEqual(
          expectedSurface,
        );
        expect(baseline.state, `${scenario.name}: idle before any gesture`).toBe('idle');
        expect(baseline.pending, `${scenario.name}: no pending intent before any gesture`).toBe(false);
        expect(baseline.rms, `${scenario.name}: silent before any gesture`).toBe(0);
        expect(baseline.gestures, `${scenario.name}: no input before the event`).toEqual([]);

        // The page timer dispatches the untrusted event (only after the reveal); wait for it.
        const atDispatch = await waitForSample(
          readings,
          (sample) => sample.synthetic !== null,
          10000,
          `${scenario.name}: script-dispatched event`,
        );
        expect(atDispatch.revealed, `${scenario.name}: the event lands after reveal`).toBe(true);
        expect(atDispatch.surface, `${scenario.name}: the handle is unchanged at dispatch`).toEqual(expectedSurface);
        expect(atDispatch.synthetic?.state, `${scenario.name}: still idle at dispatch`).toBe('idle');
        expect(atDispatch.synthetic?.pending, `${scenario.name}: no pending intent at dispatch`).toBe(false);
        expect(atDispatch.synthetic?.rms, `${scenario.name}: silent at dispatch`).toBe(0);
        const dispatchedInputs = atDispatch.gestures.filter((gesture) => gesture.type === scenario.type);
        expect(dispatchedInputs.length, `${scenario.name}: the untrusted event reached the page`).toBeGreaterThan(0);
        expect(
          dispatchedInputs.every((gesture) => gesture.trusted === false),
          `${scenario.name}: the dispatched event is untrusted`,
        ).toBe(true);

        await sleep(scenario.tone === 'held' ? 1200 : 2000);
        if (tone) {
          // Tone arriving after the untrusted event must not consume a phantom intent either.
          tone.release();
          releaseTone = null;
          await waitForSample(
            readings,
            (sample) => sample.synthetic !== null && sample.tone === 'object',
            15000,
            `${scenario.name}: Tone ready after the event`,
          );
          await sleep(1500);
        }

        const observed = readings.filter((sample) => sample.synthetic !== null);
        expect(observed.length, `${scenario.name}: sampled across the whole window`).toBeGreaterThan(20);
        const surfaces = observed.map((sample) => JSON.stringify(sample.surface));
        expect(
          [...new Set(surfaces)],
          `${scenario.name}: the handle never changes shape (still the read-only facade at the end)`,
        ).toEqual([JSON.stringify(expectedSurface)]);
        expect(
          observed.every((sample) => sample.surface?.frozen === true && Object.values(sample.surface.mutators).every((kind) => kind === 'undefined')),
          `${scenario.name}: frozen, and no start/hold/mute/recipe/dispose method in any sample`,
        ).toBe(true);
        expect(
          [...new Set(observed.map((sample) => sample.state))],
          `${scenario.name}: state stays idle (no waiting/starting/running)`,
        ).toEqual(['idle']);
        expect(
          observed.some((sample) => sample.pending === true),
          `${scenario.name}: no pending transition`,
        ).toBe(false);
        expect(
          observed.every((sample) => sample.rms === 0),
          `${scenario.name}: RMS is exactly zero in every sample`,
        ).toBe(true);
        const final = observed.at(-1)!;
        expect(final.gestures.every((gesture) => gesture.trusted === false), `${scenario.name}: no trusted gesture`).toBe(
          true,
        );
        expect(probe.external, `${scenario.name}: no external request`).toEqual([]);
        expect(probe.dialogs).toEqual([]);
        expect(probe.pageErrors).toEqual([]);
        console.log(
          `[audio-diagnostics] ${scenario.name}: handle=${expectedSurface.keys.join(',')} frozen=true mutators=none samples=${observed.length} states=idle peakRms=0`,
        );
      } finally {
        if (releaseTone) releaseTone();
        await context.close();
      }
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 1b. `/` — a real trusted gesture still starts the score, and the handle stays the facade
  // ---------------------------------------------------------------------------------------------
  test('1b. a trusted click still starts the score and the handle is still the facade while running', async (
    { browser },
    testInfo,
  ) => {
    test.skip(testInfo.project.name !== 'desktop', 'runs once from the desktop project');
    const context: BrowserContext = await browser.newContext({
      viewport: DESKTOP_VIEWPORT,
      deviceScaleFactor: 1,
      baseURL: APP_URL,
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    const probe: PageProbe = trackPage(page);
    const expectedSurface: HandleSurface = { keys: VINYL_BAR_GETTERS, frozen: true, mutators: NOT_PUBLISHED };
    try {
      await page.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
      await page.goto('/?city=Tokyo&clock=19.0', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () =>
          document.querySelector('.stage')?.getAttribute('data-stage') === '3' &&
          Boolean((window as unknown as { __MOMENT_DEBUG__?: unknown }).__MOMENT_DEBUG__) &&
          typeof (window as unknown as { Tone?: unknown }).Tone !== 'undefined' &&
          Boolean((window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__),
        null,
        { timeout: 30000 },
      );
      await expect.poll(async () => (await readHandle(page))?.state ?? 'none', { timeout: 15000 }).toBe('idle');
      const idle = await readHandle(page);
      expect(idle?.surface, 'the handle is the facade before the gesture').toEqual(expectedSurface);

      // One real click: the app's own trusted boundary starts the score.
      await page.locator('#moment-message').click();
      await expect.poll(async () => (await readHandle(page))?.state ?? 'none', { timeout: 15000 }).toBe('running');
      await expect.poll(async () => (await readHandle(page))?.level ?? 0, { timeout: 15000 }).toBeGreaterThan(0.0005);
      const playing = await readHandle(page);
      expect(playing?.surface, 'the handle is still the facade while the score runs').toEqual(expectedSurface);
      expect(playing?.lane, 'the vinyl-bar score still reports its lane through the facade').toBeTruthy();
      expect(playing?.pending).toBe(false);
      expect(probe.dialogs).toEqual([]);
      expect(probe.pageErrors).toEqual([]);
      console.log(
        `[audio-diagnostics] trusted click: state=${playing?.state} lane=${playing?.lane} RMS=${playing?.level.toFixed(5)} handle=${playing?.surface.keys.join(',')}`,
      );
    } finally {
      await context.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 2. Replay — primed and retried handles are the same facade; the gate alone releases the output
  // ---------------------------------------------------------------------------------------------
  test('2. a primed and a retried replay publish the same read-only handle; only the snapshot gate releases the sound', async (
    { browser },
    testInfo,
  ) => {
    test.skip(testInfo.project.name !== 'desktop', 'runs once from the desktop project');
    const first = readLegacyFixtures().sort((a, b) => a.seq - b.seq)[0];
    const expectedSurface: HandleSurface = { keys: CATHEDRAL_GETTERS, frozen: true, mutators: NOT_PUBLISHED };
    const context: BrowserContext = await browser.newContext({
      viewport: DESKTOP_VIEWPORT,
      deviceScaleFactor: 1,
      baseURL: APP_URL,
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    const probe: PageProbe = trackPage(page);
    let releaseTone: (() => void) | null = null;
    try {
      // Break the FIRST snapshot-gate read (and hold it briefly, so the primed handle can be
      // inspected): the gate must fail, the player must fall back to the stored image with the
      // notice, and only the second attempt may pass. The <img> request is left alone.
      let gateFetches = 0;
      await page.route(`**/snapshots/${first.id}/full.webp`, async (route) => {
        if (route.request().resourceType() !== 'fetch') {
          await route.continue();
          return;
        }
        gateFetches += 1;
        if (gateFetches === 1) {
          await sleep(700);
          await route.fulfill({ status: 503, contentType: 'text/plain', body: 'snapshot gate fixture failure' });
          return;
        }
        await route.continue();
      });

      const tone = await holdTone(page);
      releaseTone = tone.release;
      await page.goto(`/m/${first.id}`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.replay-image')).toBeVisible();
      await expect(page.locator('[data-live-replay]')).toHaveText('Play live replay');
      await tone.arrived;
      expect(await page.evaluate(() => typeof (window as unknown as { Tone?: unknown }).Tone)).toBe('undefined');
      expect(
        await page.evaluate(() => typeof (window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__),
        'no handle before any score exists',
      ).toBe('undefined');

      // Tap: the score is primed inside the trusted event and held silent by the replay gate.
      await page.locator('[data-live-replay]').click();
      await expect(page.locator('[data-live-replay]')).toHaveText('Stop live replay');
      await expect.poll(async () => (await readHandle(page))?.state ?? 'none', { timeout: 5000 }).toBe('waiting');
      const primed = await readHandle(page);
      expect(primed?.surface, 'the primed replay publishes the same read-only facade').toEqual(expectedSurface);
      expect(primed?.level, 'the primed score is held silent by the gate').toBe(0);
      expect(primed?.surface.mutators.holdSilent, 'the gate is not on the handle').toBe('undefined');
      expect(primed?.surface.mutators.startFromGesture, 'the start path is not on the handle').toBe('undefined');

      // The gate fails on the held snapshot: the primed score is disposed and the notice appears.
      // That failure files one `replay_errors` row against the pinned fixture, so the run ledger
      // records the exact moment id and teardown deletes it (the fixture row itself is untouched).
      trackReplayError(first.id);
      await expect(page.locator('[data-replay-notice="unavailable"]')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('.replay-canvas')).toHaveCount(0);
      await expect(page.locator('.replay-image')).toBeVisible();
      expect(
        await page.evaluate(() => typeof (window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__),
        'the failed prime released its own handle',
      ).toBe('undefined');
      expect(gateFetches, 'the snapshot gate read the stored frame').toBeGreaterThan(0);

      // Retry replay: `Try replay again` flips `playing` with no tap prime, so the score is created
      // on the replay path itself (the second publication site). The gate now passes.
      releaseTone();
      releaseTone = null;
      await page.waitForFunction(() => typeof (window as unknown as { Tone?: unknown }).Tone !== 'undefined', null, {
        timeout: 15000,
      });
      await page.locator('[data-replay-notice="unavailable"] button').click();
      await expect(page.locator('[data-replay-notice="unavailable"]')).toHaveCount(0);
      await expect(page.locator('.replay-canvas canvas')).toBeVisible({ timeout: 20000 });
      await expect.poll(async () => (await readHandle(page))?.state ?? 'none', { timeout: 20000 }).toBe('running');
      await expect.poll(async () => (await readHandle(page))?.level ?? 0, { timeout: 20000 }).toBeGreaterThan(0.0005);
      const retried = await readHandle(page);
      expect(retried?.surface, 'the retried replay publishes the same read-only facade').toEqual(expectedSurface);
      expect(retried?.level, 'the snapshot gate — not the handle — released the sound').toBeGreaterThan(0.0005);

      // Stop: the handle goes with the score; the stored image is back.
      await page.locator('[data-live-replay]').click();
      await expect(page.locator('[data-live-replay]')).toHaveText('Play live replay');
      await expect(page.locator('.replay-canvas')).toHaveCount(0);
      await expect(page.locator('.replay-image')).toBeVisible();
      await expect
        .poll(
          () =>
            page.evaluate(() => typeof (window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__),
          { timeout: 5000 },
        )
        .toBe('undefined');
      expect(probe.dialogs).toEqual([]);
      expect(probe.pageErrors).toEqual([]);
      console.log(
        `[audio-diagnostics] replay seq ${first.seq}: primed handle=${primed?.surface.keys.join(',')} level=${primed?.level} -> gate failed -> retried handle=${retried?.surface.keys.join(',')} RMS=${retried?.level.toFixed(5)} -> stop releases`,
      );
    } finally {
      if (releaseTone) releaseTone();
      await context.close();
    }
  });
});
