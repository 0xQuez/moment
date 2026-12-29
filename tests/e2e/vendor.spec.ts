// Moment — the no-CDN rule holds even when browser storage is unavailable.
//
// p5 2.4.0's runtime i18n loader fetched a translation JSON from a third-party host whenever
// `localStorage` had no cached entry — which is every private-mode or storage-blocked browser.
// The pinned self-hosted build disables that loader (vendor-patches/), so the first paint must
// work and make zero external requests with storage unavailable. This spec proves it in a real
// browser on both viewports: storage that throws on access, and storage that rejects writes.

import { expect, test, type BrowserContext, type Page, type ViewportSize } from '@playwright/test';

import { isAllowedRequestUrl, readDraftSignature, trackPage, unexpectedBadResponses, unexpectedConsoleErrors, waitForReveal } from './helpers';

const FALLBACK_VIEWPORT: ViewportSize = { width: 1280, height: 800 };

type StorageMode = 'access-throws' | 'writes-rejected';

async function newStorageBlockedPage(
  browser: import('@playwright/test').Browser,
  baseURL: string | undefined,
  viewport: ViewportSize,
  mode: StorageMode,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, baseURL });
  await context.addInitScript((storageMode: StorageMode) => {
    const deny = () => {
      throw new DOMException('storage is blocked for this E2E probe', 'SecurityError');
    };
    if (storageMode === 'access-throws') {
      // Private mode / disabled cookies: even reading the property throws.
      Object.defineProperty(window, 'localStorage', { configurable: true, get: deny });
      Object.defineProperty(window, 'sessionStorage', { configurable: true, get: deny });
    } else {
      // The reviewer's reproduction: reading works but every write is rejected.
      const proto = Object.getPrototypeOf(window.localStorage);
      proto.setItem = deny;
      proto.removeItem = deny;
      proto.clear = deny;
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          return {
            getItem: () => null,
            setItem: deny,
            removeItem: deny,
            clear: deny,
            key: () => null,
            length: 0,
          };
        },
      });
    }
  }, mode);
  const page = await context.newPage();
  return { context, page };
}

test.describe('no-CDN with browser storage unavailable', () => {
  for (const mode of ['access-throws', 'writes-rejected'] as StorageMode[]) {
    test(`/ paints its first frame, reveals and paints p5 with storage ${mode}, and makes zero external requests`, async ({
      browser,
    }, testInfo) => {
      const viewport = testInfo.project.use.viewport ?? FALLBACK_VIEWPORT;
      const { context, page } = await newStorageBlockedPage(browser, testInfo.project.use.baseURL, viewport, mode);
      const probe = trackPage(page);

      try {
        await page.goto('/', { waitUntil: 'domcontentloaded' });

        // Frame 0 is SSR and must not depend on storage.
        await expect(page.locator('.vinyl-svg')).toBeVisible();
        await expect(page.locator('#moment-message')).toBeVisible();

        // p5 loads from our own origin, the reveal completes on a painted first frame.
        await waitForReveal(page);
        const signature = await readDraftSignature(page);
        expect(signature.generatorVersion).toBe('v1.1.0');
        expect(signature.canvasWidth).toBe(800);
        expect(signature.canvasHeight).toBe(1000);
        expect(signature.seed).toMatch(/^[0-9a-f]{64}$/);

        const p5Global = await page.evaluate(() => {
          const scope = window as unknown as { p5?: { VERSION?: string } };
          return typeof scope.p5;
        });
        expect(p5Global, 'the self-hosted p5 bundle must expose window.p5').toBe('function');

        // Nothing left our origin: no CDN host, no other external host, and no translation file.
        expect(probe.cdn, 'no CDN host may be contacted').toEqual([]);
        expect(probe.external, 'only our origin and the public snapshot bucket may be contacted').toEqual([]);
        expect(
          probe.requests.filter((url) => !isAllowedRequestUrl(url)),
          'every request must stay on our origin or the snapshot bucket',
        ).toEqual([]);
        expect(
          probe.requests.filter((url) => /\.json(\?|$)/.test(new URL(url).pathname)),
          'p5 must not fetch a translation JSON at all',
        ).toEqual([]);
        expect(probe.dialogs, 'no prompt may appear').toEqual([]);
        expect(unexpectedConsoleErrors(probe)).toEqual([]);
        expect(probe.pageErrors).toEqual([]);
        expect(unexpectedBadResponses(probe)).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});
