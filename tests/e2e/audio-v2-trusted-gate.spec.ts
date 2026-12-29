// Moment — sound v2 trusted-audio gate regressions (review t_90d24ae3 → coding t_9a303ab1).
//
// Two release-blocking contracts:
//   1. A script-dispatched (untrusted) keydown/pointerdown after hydration must never start the
//      score — neither before nor after Tone arrives, and not even in a browser whose autoplay
//      policy (`--autoplay-policy=no-user-gesture-required`) would let the sound through. The
//      test asserts the full gate: no audio state change (never `waiting`/`starting`/`running`),
//      no pending intent, and zero RMS — not RMS alone, which a policy block could mask. A
//      trusted-click control on the same permissive browser proves playback is otherwise allowed.
//   2. One trusted gesture on the server-rendered message box before hydration (client chunks and
//      Tone both held) still starts the score once they land: Chromium desktop key, Chromium touch
//      and WebKit touch emulation, with the typed input and focus retained and no prompt.
//
// Observation is done entirely from a page timer and console samples (plus Node-side request /
// dialog / error probes), never `page.evaluate`, locators or `waitForFunction`: Playwright's
// evaluate grants Chromium user activation, which would mask the negative case and taint the
// pre-hydration proof. The one trusted gesture is sent through the real input pipeline.
//
// The browsers are launched directly so the permissive Chromium flag and WebKit are covered
// without changing the two project entries `npm run verify` runs for the rest of the suite.
// These tests write nothing to the backend (the world response is a fixture route).

import {
  chromium,
  devices,
  expect,
  test,
  webkit,
  type Browser,
  type BrowserContext,
  type BrowserType,
  type Page,
} from '@playwright/test';

import { APP_URL } from './app-url';
import { trackPage, type PageProbe } from './helpers';

const SAMPLE_PREFIX = '[trusted-gate-sample] ';
const DESKTOP_VIEWPORT = { width: 1280, height: 800 };
const PERMISSIVE_AUTOPLAY = ['--autoplay-policy=no-user-gesture-required'];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

interface GestureLog {
  type: string;
  trusted: boolean;
  target: string;
}

interface GateSample {
  at: number;
  shown: boolean;
  controller: string;
  tone: string;
  revealed: boolean;
  state: string;
  pending: boolean | null;
  rms: number | null;
  activation: { active: boolean | null; ever: boolean | null };
  gestures: GestureLog[];
  synthetic: { at: number; state: string; pending: boolean | null; rms: number | null } | null;
  text: string | null;
  focused: boolean;
}

interface FirstSample {
  at: number;
  point: [number, number] | null;
  focused: boolean;
  text: string;
  controller: string;
  tone: string;
  revealed: boolean;
  state: string | null;
  pending: boolean | null;
  rms: number | null;
  lane: string | null;
  adoption: {
    early: boolean;
    kind: string | null;
    contextAdopted: boolean;
    contextState: string | null;
  } | null;
  boot: { kind: string; hasContext: boolean; state: string | null; taken: boolean; error: string | null } | null;
  gestures: GestureLog[];
  activation: { active: boolean | null; ever: boolean | null };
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

function collectSamples<T>(page: Page, readings: T[]): void {
  page.on('console', (message) => {
    const text = message.text();
    if (!text.startsWith(SAMPLE_PREFIX)) return;
    try {
      readings.push(JSON.parse(text.slice(SAMPLE_PREFIX.length)) as T);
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

/** Hold every Next client chunk until the returned release function is called. */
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
      try {
        await route.continue();
      } catch {
        // The context closed before the release.
      }
    },
  );
  return { arrived, release };
}

function optionsForDevice(device: Record<string, unknown>): Record<string, unknown> {
  const { defaultBrowserType: _defaultBrowserType, ...rest } = device;
  return rest;
}

test.describe('Sound v2 trusted-audio gate', () => {
  // ---------------------------------------------------------------------------------------------
  // 1. Untrusted post-hydration input — permissive autoplay Chromium, before and after Tone
  // ---------------------------------------------------------------------------------------------
  test('1. script-dispatched keydown/pointerdown cannot start the score before or after Tone is ready', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'runs once from the desktop project');
    const browser: Browser = await chromium.launch({ args: PERMISSIVE_AUTOPLAY });
    try {
      const scenarios: { name: string; type: 'keydown' | 'pointerdown'; tone: 'held' | 'ready' }[] = [
        { name: 'before-tone-keydown', type: 'keydown', tone: 'held' },
        { name: 'before-tone-pointerdown', type: 'pointerdown', tone: 'held' },
        { name: 'after-tone-keydown', type: 'keydown', tone: 'ready' },
        { name: 'after-tone-pointerdown', type: 'pointerdown', tone: 'ready' },
      ];
      for (const scenario of scenarios) {
        const context: BrowserContext = await browser.newContext({
          viewport: DESKTOP_VIEWPORT,
          deviceScaleFactor: 1,
          baseURL: APP_URL,
          serviceWorkers: 'block',
        });
        const page = await context.newPage();
        const probe: PageProbe = trackPage(page);
        const media: string[] = [];
        page.on('request', (request) => {
          if (request.resourceType() === 'media') media.push(new URL(request.url()).pathname);
        });
        const readings: GateSample[] = [];
        collectSamples(page, readings);
        let releaseTone: (() => void) | null = null;
        try {
          await page.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
          // Everything diagnostic lives in this timer: it samples audio state, and dispatches the
          // untrusted event itself once the hydrated, revealed page is ready (before or after
          // Tone, per the scenario). No Playwright evaluate runs during the observation window.
          await page.addInitScript(
            ({ prefix, type, toneMode }) => {
              interface SampleGesture {
                type: string;
                trusted: boolean;
                target: string;
              }
              interface SampleHost {
                __MOMENT_AUDIO__?: {
                  getState(): string;
                  hasPendingIntent?(): boolean;
                  getLevel?(): number;
                };
                __MOMENT_DEBUG__?: unknown;
                Tone?: unknown;
              }
              const w = window as unknown as SampleHost;
              const gestures: SampleGesture[] = [];
              let synthetic: { at: number; state: string; pending: boolean | null; rms: number | null } | null = null;
              let dispatched = false;
              for (const eventType of ['keydown', 'pointerdown', 'click']) {
                window.addEventListener(
                  eventType,
                  (event) => {
                    const target = event.target as (HTMLElement & { tagName?: string }) | null;
                    gestures.push({
                      type: eventType,
                      trusted: event.isTrusted,
                      target: target?.id || (typeof target?.className === 'string' ? target.className : '') || target?.tagName || '',
                    });
                  },
                  true,
                );
              }
              const activation = () => {
                const nav = navigator as Navigator & { userActivation?: { isActive?: boolean; hasBeenActive?: boolean } };
                return {
                  active: nav.userActivation && typeof nav.userActivation.isActive === 'boolean' ? nav.userActivation.isActive : null,
                  ever:
                    nav.userActivation && typeof nav.userActivation.hasBeenActive === 'boolean'
                      ? nav.userActivation.hasBeenActive
                      : null,
                };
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
                if (
                  !dispatched &&
                  shown &&
                  revealed &&
                  audio &&
                  (toneMode === 'held' ? !toneReady : toneReady)
                ) {
                  dispatched = true;
                  synthetic = {
                    at: Date.now(),
                    state: audio.getState(),
                    pending: audio.hasPendingIntent ? audio.hasPendingIntent() : null,
                    rms: audio.getLevel ? audio.getLevel() : null,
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
                      controller: typeof audio,
                      tone: typeof w.Tone,
                      revealed,
                      state: audio ? audio.getState() : 'none',
                      pending: audio && audio.hasPendingIntent ? audio.hasPendingIntent() : null,
                      rms: audio && audio.getLevel ? audio.getLevel() : null,
                      activation: activation(),
                      gestures: gestures.slice(),
                      synthetic,
                      text: box ? box.value : null,
                      focused: document.activeElement === box,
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
          expect(baseline.state, `${scenario.name}: idle before the event`).toBe('idle');
          expect(baseline.pending, `${scenario.name}: no pending intent before the event`).toBe(false);
          expect(baseline.rms, `${scenario.name}: silent before the event`).toBe(0);
          expect(baseline.activation.ever, `${scenario.name}: no activation before the event`).toBe(false);
          expect(baseline.gestures, `${scenario.name}: no input before the event`).toEqual([]);

          // The page timer dispatches the untrusted event (only after the reveal); wait for it.
          const atDispatch = await waitForSample(
            readings,
            (sample) => sample.synthetic !== null,
            5000,
            `${scenario.name}: script-dispatched event`,
          );
          expect(atDispatch.revealed, `${scenario.name}: the event lands after reveal`).toBe(true);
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
            // Tone arriving after the untrusted event must not consume a phantom remembered intent.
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
          const states = [...new Set(observed.map((sample) => sample.state))];
          expect(observed.length, `${scenario.name}: sampled across the whole window`).toBeGreaterThan(20);
          expect(states, `${scenario.name}: state stays idle (no waiting/starting/running)`).toEqual(['idle']);
          expect(
            observed.some((sample) => sample.state === 'waiting' || sample.state === 'starting'),
            `${scenario.name}: no transition state was ever entered`,
          ).toBe(false);
          expect(
            observed.some((sample) => sample.pending === true),
            `${scenario.name}: no pending transition`,
          ).toBe(false);
          expect(
            observed.some((sample) => sample.rms !== null && sample.rms > 0),
            `${scenario.name}: no sample above zero RMS`,
          ).toBe(false);
          expect(
            observed.every((sample) => sample.rms === 0),
            `${scenario.name}: RMS is exactly zero in every sample`,
          ).toBe(true);
          expect(
            observed.every((sample) => sample.activation.ever === false),
            `${scenario.name}: no trusted user activation was granted`,
          ).toBe(true);
          const final = observed.at(-1)!;
          expect(final.text, `${scenario.name}: the message box is unchanged`).toBe('');
          expect(final.gestures.every((gesture) => gesture.trusted === false), `${scenario.name}: no trusted gesture`).toBe(
            true,
          );
          expect(
            final.gestures.filter((gesture) => gesture.type === scenario.type && gesture.trusted).length,
            `${scenario.name}: zero trusted ${scenario.type} events`,
          ).toBe(0);
          expect(media, `${scenario.name}: no media request`).toEqual([]);
          expect(probe.external, `${scenario.name}: no external request`).toEqual([]);
          expect(probe.dialogs).toEqual([]);
          expect(probe.pageErrors).toEqual([]);
          console.log(
            `[trusted-gate] ${scenario.name}: states=${states.join(',')} samples=${observed.length} pending=false peakRms=0`,
          );
        } finally {
          if (releaseTone) releaseTone();
          await context.close();
        }
      }

      // Positive control on the same permissive browser: a real click does start audible output,
      // so the zero RMS above is the app's trust guard and not a browser policy block. An
      // untrusted click on the mute toggle changes neither the preference nor the score.
      const control = await browser.newContext({
        viewport: DESKTOP_VIEWPORT,
        deviceScaleFactor: 1,
        baseURL: APP_URL,
        serviceWorkers: 'block',
      });
      const controlPage = await control.newPage();
      const controlProbe: PageProbe = trackPage(controlPage);
      const readControl = () =>
        controlPage.evaluate(() => {
          const w = window as unknown as {
            __MOMENT_AUDIO__?: { getState(): string; hasPendingIntent?(): boolean; getLevel?(): number };
          };
          const audio = w.__MOMENT_AUDIO__;
          return audio
            ? {
                state: audio.getState(),
                pending: audio.hasPendingIntent ? audio.hasPendingIntent() : false,
                level: audio.getLevel ? audio.getLevel() : 0,
              }
            : null;
        });
      try {
        await controlPage.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
        await controlPage.goto('/', { waitUntil: 'domcontentloaded' });
        await controlPage.waitForFunction(
          () =>
            document.querySelector('.stage')?.getAttribute('data-stage') === '3' &&
            Boolean((window as unknown as { __MOMENT_DEBUG__?: unknown }).__MOMENT_DEBUG__) &&
            typeof (window as unknown as { Tone?: unknown }).Tone !== 'undefined' &&
            Boolean((window as unknown as { __MOMENT_AUDIO__?: unknown }).__MOMENT_AUDIO__),
          null,
          { timeout: 30000 },
        );
        await expect
          .poll(() => readControl().then((audio) => audio?.state ?? 'none'), { timeout: 15000 })
          .toBe('idle');

        const mute = controlPage.locator('.audio-toggle');
        await expect(mute).toHaveCount(1);
        await mute.evaluate((element) => (element as HTMLElement).click());
        await controlPage.waitForTimeout(300);
        await expect(mute, 'an untrusted mute click must not flip the control').toHaveAttribute('data-muted', 'false');
        expect(
          await controlPage.evaluate(() => window.localStorage.getItem('moment_muted')),
          'an untrusted mute click must not write the preference',
        ).toBeNull();
        const afterMute = await readControl();
        expect(afterMute?.state, 'an untrusted mute click starts nothing').toBe('idle');
        expect(afterMute?.pending).toBe(false);
        expect(afterMute?.level).toBe(0);

        // Trusted gesture: permissive Chromium really does play.
        await controlPage.locator('#moment-message').click();
        await expect
          .poll(() => readControl().then((audio) => audio?.state ?? 'none'), { timeout: 15000 })
          .toBe('running');
        await expect
          .poll(() => readControl().then((audio) => audio?.level ?? 0), { timeout: 15000 })
          .toBeGreaterThan(0.0005);
        const playing = await readControl();
        expect(controlProbe.dialogs).toEqual([]);
        expect(controlProbe.pageErrors).toEqual([]);
        console.log(
          `[trusted-gate] permissive-control: trusted click -> ${playing?.state}, RMS ${playing?.level.toFixed(5)}`,
        );
      } finally {
        await control.close();
      }
    } finally {
      await browser.close();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // 2. One trusted pre-hydration gesture — Chromium desktop, Chromium touch, WebKit touch
  // ---------------------------------------------------------------------------------------------
  test('2. one trusted gesture before hydration starts the score on Chromium desktop, Chromium touch and WebKit touch', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'runs once from the desktop project');
    const profiles: {
      name: string;
      engine: BrowserType;
      device: Record<string, unknown>;
      touch: boolean;
    }[] = [
      { name: 'chromium-desktop-key', engine: chromium, device: {}, touch: false },
      {
        name: 'chromium-pixel7-tap',
        engine: chromium,
        device: devices['Pixel 7'] as unknown as Record<string, unknown>,
        touch: true,
      },
      {
        name: 'webkit-iphone13-tap',
        engine: webkit,
        device: devices['iPhone 13'] as unknown as Record<string, unknown>,
        touch: true,
      },
    ];

    for (const profile of profiles) {
      const browser: Browser = await profile.engine.launch();
      try {
        const context: BrowserContext = await browser.newContext({
          ...optionsForDevice(profile.device),
          baseURL: APP_URL,
          serviceWorkers: 'block',
        });
        const page = await context.newPage();
        const probe: PageProbe = trackPage(page);
        const media: string[] = [];
        page.on('request', (request) => {
          if (request.resourceType() === 'media') media.push(new URL(request.url()).pathname);
        });
        const readings: FirstSample[] = [];
        collectSamples(page, readings);
        let heldChunks = 0;
        let releaseChunks: (() => void) | null = null;
        let releaseTone: (() => void) | null = null;
        try {
          await page.route('**/api/world**', (route) => route.fulfill({ json: fixtureWorld() }));
          // A page-side sampler only: no Playwright evaluate before the trusted gesture (Chromium
          // would treat it as user activation), focus is set from the timer for the desktop key.
          await page.addInitScript(
            ({ prefix, mobile }) => {
              interface SampleGesture {
                type: string;
                trusted: boolean;
                target: string;
              }
              interface SampleHost {
                __MOMENT_AUDIO__?: {
                  getState(): string;
                  hasPendingIntent?(): boolean;
                  getLevel?(): number;
                  getLane?(): string | null;
                  getActivation?(): {
                    early: boolean;
                    kind: string | null;
                    contextAdopted: boolean;
                    contextState: string | null;
                  };
                };
                __MOMENT_DEBUG__?: unknown;
                __MOMENT_FIRST_GESTURE__?: {
                  kind: string;
                  at: number;
                  error: string;
                  context: { state: string } | null;
                  taken?: boolean;
                };
                Tone?: unknown;
              }
              const w = window as unknown as SampleHost;
              const gestures: SampleGesture[] = [];
              let focusAttempted = false;
              for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown', 'keyup', 'click']) {
                window.addEventListener(
                  type,
                  (event) => {
                    const target = event.target as (HTMLElement & { tagName?: string }) | null;
                    gestures.push({
                      type,
                      trusted: event.isTrusted,
                      target: target?.id || (typeof target?.className === 'string' ? target.className : '') || target?.tagName || '',
                    });
                  },
                  true,
                );
              }
              const activation = () => {
                const nav = navigator as Navigator & { userActivation?: { isActive?: boolean; hasBeenActive?: boolean } };
                return {
                  active: nav.userActivation && typeof nav.userActivation.isActive === 'boolean' ? nav.userActivation.isActive : null,
                  ever:
                    nav.userActivation && typeof nav.userActivation.hasBeenActive === 'boolean'
                      ? nav.userActivation.hasBeenActive
                      : null,
                };
              };
              window.setInterval(() => {
                const box = document.querySelector('#moment-message') as HTMLTextAreaElement | null;
                const rect = box ? box.getBoundingClientRect() : null;
                const shown = Boolean(
                  box && rect && rect.width > 0 && rect.height > 0 && window.getComputedStyle(box).visibility === 'visible',
                );
                if (!mobile && shown && !focusAttempted) {
                  focusAttempted = true;
                  box!.focus({ preventScroll: true });
                }
                const audio = w.__MOMENT_AUDIO__;
                const boot = w.__MOMENT_FIRST_GESTURE__;
                console.log(
                  prefix +
                    JSON.stringify({
                      at: Date.now(),
                      point: shown && rect ? [rect.x + rect.width / 2, rect.y + rect.height / 2] : null,
                      focused: document.activeElement === box,
                      text: box ? box.value : '',
                      controller: typeof audio,
                      tone: typeof w.Tone,
                      revealed:
                        document.querySelector('.stage')?.getAttribute('data-stage') === '3' && Boolean(w.__MOMENT_DEBUG__),
                      state: audio ? audio.getState() : null,
                      pending: audio && audio.hasPendingIntent ? audio.hasPendingIntent() : null,
                      rms: audio && audio.getLevel ? audio.getLevel() : null,
                      lane: audio && audio.getLane ? audio.getLane() : null,
                      adoption: audio && audio.getActivation ? audio.getActivation() : null,
                      boot: boot
                        ? {
                            kind: boot.kind,
                            hasContext: Boolean(boot.context),
                            state: boot.context ? boot.context.state : null,
                            taken: Boolean(boot.taken),
                            error: boot.error || null,
                          }
                        : null,
                      gestures: gestures.slice(),
                      activation: activation(),
                    }),
                );
              }, 40);
            },
            { prefix: SAMPLE_PREFIX, mobile: profile.touch },
          );
          const chunks = await holdClientChunks(page);
          const tone = await holdTone(page);
          releaseChunks = chunks.release;
          releaseTone = tone.release;
          await page.goto('/', { waitUntil: 'commit' });
          void chunks.arrived.then(() => {
            heldChunks += 1;
          });

          const pre = await waitForSample(
            readings,
            (sample) =>
              sample.point !== null &&
              (profile.touch || sample.focused) &&
              heldChunks > 0 &&
              sample.controller === 'undefined' &&
              sample.tone === 'undefined',
            12000,
            `${profile.name}: SSR input visible with chunks held`,
          );
          expect(pre.gestures, `${profile.name}: no input before the gesture`).toEqual([]);
          if (pre.activation.ever !== null) {
            expect(pre.activation.ever, `${profile.name}: no activation before the gesture`).toBe(false);
          }

          // Exactly one trusted gesture on the visible server-rendered field.
          const action = profile.touch ? 'touchend' : 'keydown';
          if (profile.touch) {
            expect(pre.point, `${profile.name}: the message box has a point to tap`).not.toBeNull();
            await page.touchscreen.tap(pre.point![0], pre.point![1]);
          } else {
            await page.keyboard.press('h');
          }

          await waitForSample(
            readings,
            (sample) =>
              sample.gestures.some((gesture) => gesture.type === action) &&
              Boolean(sample.boot) &&
              sample.boot!.state === 'running',
            5000,
            `${profile.name}: gesture recorded and context unlocked`,
          );
          // Let the browser finish delivering the rest of the tap/keystroke event sequence
          // (pointerup/touchend/click or keyup) so the log compared after hydration is complete.
          await sleep(160);
          const atGesture = readings.at(-1)!;
          expect(atGesture.controller, `${profile.name}: still before hydration`).toBe('undefined');
          expect(atGesture.tone, `${profile.name}: still before Tone`).toBe('undefined');
          expect(atGesture.boot?.kind, `${profile.name}: the inline bootstrap recorded the gesture`).toMatch(
            /pointerdown|keydown/,
          );
          expect(atGesture.boot?.hasContext, `${profile.name}: the gesture created a context inside the event`).toBe(true);
          expect(atGesture.boot?.state, `${profile.name}: the context is running`).toBe('running');
          expect(atGesture.boot?.error, `${profile.name}: unlocking raised no error`).toBeNull();
          const actionEvents = atGesture.gestures.filter((gesture) => gesture.type === action);
          expect(actionEvents.length, `${profile.name}: exactly one trusted ${action}`).toBe(1);
          expect(actionEvents[0].trusted, `${profile.name}: the gesture was trusted`).toBe(true);
          expect(actionEvents[0].target, `${profile.name}: the gesture hit the message box`).toBe('moment-message');
          expect(atGesture.gestures.every((gesture) => gesture.trusted), `${profile.name}: no untrusted input`).toBe(true);
          expect(atGesture.focused, `${profile.name}: focus is on the message box`).toBe(true);
          expect(atGesture.text, `${profile.name}: the typed key is retained`).toBe(profile.touch ? '' : 'h');

          // Hydration lands and Tone is still held: the one gesture must survive both waits.
          chunks.release();
          releaseChunks = null;
          await tone.arrived;
          const hydrated = await waitForSample(
            readings,
            (sample) => sample.revealed && sample.tone === 'undefined',
            14000,
            `${profile.name}: revealed with Tone still held`,
          );
          expect(hydrated.controller, `${profile.name}: the controller mounted after hydration`).toBe('object');
          expect(hydrated.tone, `${profile.name}: Tone is still loading after hydration`).toBe('undefined');
          await sleep(1500);
          tone.release();
          releaseTone = null;

          const final = await waitForSample(
            readings,
            (sample) =>
              sample.revealed &&
              sample.tone === 'object' &&
              sample.controller === 'object' &&
              sample.state === 'running' &&
              (sample.rms ?? 0) > 0.0005,
            20000,
            `${profile.name}: score running with positive RMS`,
          );
          expect(final.state, `${profile.name}: the score is running`).toBe('running');
          expect(final.pending, `${profile.name}: the remembered intent is spent`).toBe(false);
          expect(final.rms, `${profile.name}: the score is audible`).toBeGreaterThan(0.0005);
          expect(final.adoption?.early, `${profile.name}: the pre-hydration gesture is the activation`).toBe(true);
          expect(final.adoption?.contextAdopted, `${profile.name}: Tone plays in the gesture-unlocked context`).toBe(true);
          expect(final.adoption?.contextState, `${profile.name}: the adopted context is running`).toBe('running');
          expect(final.lane, `${profile.name}: the score reports its lane`).toBeTruthy();
          expect(final.gestures, `${profile.name}: no second gesture was given`).toEqual(atGesture.gestures);
          expect(final.focused, `${profile.name}: focus is retained`).toBe(true);
          expect(final.text, `${profile.name}: the typed key is still retained`).toBe(atGesture.text);
          expect(media, `${profile.name}: no media request`).toEqual([]);
          expect(probe.external, `${profile.name}: no external request`).toEqual([]);
          expect(probe.dialogs, `${profile.name}: no autoplay or permission prompt`).toEqual([]);
          expect(probe.pageErrors, `${profile.name}: no page error`).toEqual([]);
          console.log(
            `[trusted-gate] ${profile.name}: ${final.state}, ${atGesture.boot?.kind}, RMS ${final.rms?.toFixed(5)}, lane ${final.lane}, early=${final.adoption?.early}, adopted=${final.adoption?.contextAdopted}`,
          );
        } finally {
          if (releaseChunks) releaseChunks();
          if (releaseTone) releaseTone();
          await context.close();
        }
      } finally {
        await browser.close();
      }
    }
  });
});
