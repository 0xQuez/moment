// Moment — shared E2E helpers: request/error probes, the draft reveal, canvas sampling and the
// replay-vs-snapshot pixel diff. Nothing here knows about a specific test; the assertions live in
// `smoke.spec.ts`.

import type { Page } from '@playwright/test';

import { APP_URL } from './app-url';
import { assertDisposableBackend } from './db';

const APP_ORIGIN = new URL(APP_URL).origin;

// The configured backend's origin is where the app's own Storage lives. On the hosted project
// that is `https://<ref>.supabase.co` (also allowed by the `.supabase.co` rule below); against
// the disposable backend it is that backend's local origin. Nothing else becomes allowed.
let cachedStorageOrigin: string | null | undefined;
function storageOrigin(): string | null {
  if (cachedStorageOrigin !== undefined) return cachedStorageOrigin;
  try {
    cachedStorageOrigin = new URL(assertDisposableBackend().url).origin;
  } catch {
    cachedStorageOrigin = null;
  }
  return cachedStorageOrigin;
}

/** Hosts that must never appear in any request (the "no CDN" rule, errors named explicitly). */
export const CDN_HOSTS = [
  'unpkg.com',
  'cdn.jsdelivr.net',
  'cdnjs.cloudflare.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'ajax.googleapis.com',
  'code.jquery.com',
  'esm.sh',
  'skypack.dev',
];

/**
 * Anything that is not our origin, a `data:`/`blob:` URL or the public `snapshots` bucket on
 * the configured Supabase backend is an external request. The bucket is allowed because the
 * snapshot and thumbnail images live there (that is the app's own storage, not a CDN).
 */
export function isAllowedRequestUrl(url: string): boolean {
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:')) return true;
  try {
    const parsed = new URL(url);
    if (parsed.origin === APP_ORIGIN) return true;
    if (parsed.origin === storageOrigin()) return true;
    return parsed.hostname.endsWith('.supabase.co');
  } catch {
    return false;
  }
}

export interface PageProbe {
  requests: string[];
  external: string[];
  cdn: string[];
  consoleErrors: string[];
  pageErrors: string[];
  badResponses: string[];
  dialogs: string[];
}

/** Collect what a page did: external requests, console/page errors, 4xx/5xx, native dialogs. */
export function trackPage(page: Page): PageProbe {
  const probe: PageProbe = {
    requests: [],
    external: [],
    cdn: [],
    consoleErrors: [],
    pageErrors: [],
    badResponses: [],
    dialogs: [],
  };

  page.on('request', (request) => {
    const url = request.url();
    probe.requests.push(url);
    if (isAllowedRequestUrl(url)) return;
    probe.external.push(url);
    try {
      const host = new URL(url).hostname;
      if (CDN_HOSTS.some((cdn) => host === cdn || host.endsWith(`.${cdn}`))) probe.cdn.push(url);
    } catch {
      // An unparseable URL is already recorded in `external`.
    }
  });
  page.on('console', (message) => {
    if (message.type() === 'error') probe.consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => probe.pageErrors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) {
      probe.badResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
  page.on('dialog', (dialog) => {
    probe.dialogs.push(`${dialog.type()}: ${dialog.message()}`);
    void dialog.dismiss();
  });

  return probe;
}

/** Console errors Chrome logs for a response we deliberately provoked (e.g. the 400 link test). */
export function unexpectedConsoleErrors(probe: PageProbe, expectedStatuses: number[] = []): string[] {
  return probe.consoleErrors.filter((text) => {
    if (!/Failed to load resource/.test(text)) return true;
    return !expectedStatuses.some((status) => text.includes(`status of ${status}`));
  });
}

/** Four- and five-hundred responses other than the ones a test provoked on purpose. */
export function unexpectedBadResponses(probe: PageProbe, expected: RegExp[] = []): string[] {
  return probe.badResponses.filter((entry) => !expected.some((pattern) => pattern.test(entry)));
}

/** Wait for the `/` reveal to finish (`data-stage="3"`) and the first painted frame to exist. */
export async function waitForReveal(page: Page): Promise<void> {
  await page.waitForFunction(() => document.querySelector('.stage')?.getAttribute('data-stage') === '3', null, {
    timeout: 30000,
  });
  await page.waitForFunction(() => Boolean((window as unknown as { __MOMENT_DEBUG__?: unknown }).__MOMENT_DEBUG__), null, {
    timeout: 20000,
  });
}

/** Open a `/` draft URL and wait until the reveal is done. */
export async function openDraft(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await waitForReveal(page);
}

export interface DraftSignature {
  seed: string;
  paletteHash: string;
  generatorVersion: string;
  tSeconds: number;
  sample: number[];
  canvasWidth: number;
  canvasHeight: number;
}

/**
 * The draft's identity (`window.__MOMENT_DEBUG__`) plus a 32x40 downscale of what the canvas is
 * actually painting right now — small enough to send back to Node, big enough to see a change.
 */
export async function readDraftSignature(page: Page): Promise<DraftSignature> {
  return page.evaluate(() => {
    const debug = (
      window as unknown as {
        __MOMENT_DEBUG__?: { seed: string; paletteHash: string; generatorVersion: string; tSeconds: number };
      }
    ).__MOMENT_DEBUG__;
    const canvas = document.querySelector('.stage canvas') as HTMLCanvasElement | null;
    if (!debug) throw new Error('window.__MOMENT_DEBUG__ is missing');
    if (!canvas) throw new Error('the stage canvas is missing');

    const width = 32;
    const height = 40;
    const small = document.createElement('canvas');
    small.width = width;
    small.height = height;
    const ctx = small.getContext('2d');
    if (!ctx) throw new Error('a 2D context is unavailable for sampling');
    ctx.drawImage(canvas, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    const sample: number[] = [];
    for (let i = 0; i < data.length; i += 4) sample.push(data[i], data[i + 1], data[i + 2]);

    return {
      seed: debug.seed,
      paletteHash: debug.paletteHash,
      generatorVersion: debug.generatorVersion,
      tSeconds: debug.tSeconds,
      sample,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
    };
  });
}

/** Normalised mean absolute difference (0..1) between two same-size RGB byte samples. */
export function meanAbsDiff(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / (a.length * 255);
}

export interface SnapshotPixelDiff {
  diff: number;
  width: number;
  height: number;
  storedWidth: number;
  storedHeight: number;
}

/**
 * Compare the replay canvas in the page with the stored snapshot, pixel for pixel: the saved
 * WebP is fetched in the browser (same-origin CORS is open on the public bucket), decoded and
 * drawn into an 800x1000 canvas, then both buffers are diffed channel by channel.
 */
export async function measureReplayPixelDiff(page: Page, snapshotUrl: string): Promise<SnapshotPixelDiff> {
  return page.evaluate(async (url) => {
    const canvas = document.querySelector('.replay-canvas canvas') as HTMLCanvasElement | null;
    if (!canvas) throw new Error('the replay canvas is missing');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('the replay canvas has no 2D context');
    const rendered = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

    const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (!response.ok) throw new Error(`stored snapshot answered ${response.status}`);
    const bitmap = await createImageBitmap(await response.blob());
    const storedWidth = bitmap.width;
    const storedHeight = bitmap.height;

    const stored = document.createElement('canvas');
    stored.width = canvas.width;
    stored.height = canvas.height;
    const storedCtx = stored.getContext('2d');
    if (!storedCtx) throw new Error('no 2D context for the stored snapshot');
    storedCtx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const storedData = storedCtx.getImageData(0, 0, canvas.width, canvas.height).data;

    let sum = 0;
    let channels = 0;
    for (let i = 0; i + 3 < rendered.length; i += 4) {
      sum += Math.abs(rendered[i] - storedData[i]);
      sum += Math.abs(rendered[i + 1] - storedData[i + 1]);
      sum += Math.abs(rendered[i + 2] - storedData[i + 2]);
      channels += 3;
    }

    return {
      diff: sum / (channels * 255),
      width: canvas.width,
      height: canvas.height,
      storedWidth,
      storedHeight,
    };
  }, snapshotUrl);
}
