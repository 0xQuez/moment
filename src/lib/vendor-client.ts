// Moment — local vendor loader for the two self-hosted browser bundles.
//
// p5 (visuals) and Tone (audio) ship as pinned files in `public/vendor/` (see
// docs/vendor-pins.json). They are injected from our own origin as classic <script> tags:
// no CDN, no remote URL, and nothing is requested until a client component asks for it.
// One shared promise per file means concurrent callers (the page shell prefetch and the canvas)
// await the same request.

export type VendorKey = 'p5' | 'Tone';

const VENDOR_SRC: Record<VendorKey, string> = {
  p5: '/vendor/p5.min.js',
  Tone: '/vendor/Tone.js',
};

/**
 * p5 2.x ships an i18n loader that, at bundle evaluation, tries to fetch
 * `./<navigator.language>.json` and — when that fails — a translation JSON from its own
 * jsDelivr host path. That fallback is the only remote request the vendored bundle makes, and
 * Moment allows zero. p5 looks up `localStorage["<language>-<version>"]` first and skips both
 * fetches when a cached JSON blob exists, so we seed an empty `{}` under that exact key before
 * the script runs: p5 then falls back to its built-in English messages.
 * Must match `libraries.p5.version` in docs/vendor-pins.json (asserted by tests/ui.test.mjs).
 */
export const P5_VERSION = '2.4.0';

const pending = new Map<VendorKey, Promise<void>>();

function quietP5TranslationFetch(): void {
  try {
    const key = `${navigator.language}-${P5_VERSION}`;
    if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, '{}');
  } catch {
    // Storage blocked: p5's own fetch falls through to its built-in English strings either way;
    // the CDN attempt is the only downside and it cannot be silenced without storage.
  }
}

function vendorGlobal(key: VendorKey): unknown {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as Record<string, unknown>)[key];
}

/** True once the bundle's global (`window.p5` / `window.Tone`) exists. */
export function isVendorReady(key: VendorKey): boolean {
  return vendorGlobal(key) !== undefined;
}

function findScript(key: VendorKey): HTMLScriptElement | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLScriptElement>(`script[data-vendor="${key}"]`);
}

/**
 * Load one bundle and resolve once its global is present. Rejects (and forgets the request so a
 * later call can retry) when the file fails to load. Browser only.
 */
export function loadVendor(key: VendorKey): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('vendor-client: no browser window'));
  }
  if (isVendorReady(key)) return Promise.resolve();

  const inFlight = pending.get(key);
  if (inFlight) return inFlight;

  const promise = new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      pending.delete(key);
      reject(error);
    };
    const settle = () => {
      if (isVendorReady(key)) resolve();
      else fail(new Error(`vendor-client: ${VENDOR_SRC[key]} loaded without window.${key}`));
    };

    let script = findScript(key);
    if (!script) {
      if (key === 'p5') quietP5TranslationFetch();
      script = document.createElement('script');
      script.src = VENDOR_SRC[key];
      script.async = true;
      script.dataset.vendor = key;
      document.head.appendChild(script);
    }
    script.addEventListener('load', settle, { once: true });
    script.addEventListener(
      'error',
      () => {
        script?.remove();
        fail(new Error(`vendor-client: could not load ${VENDOR_SRC[key]}`));
      },
      { once: true },
    );
  });

  pending.set(key, promise);
  return promise;
}
