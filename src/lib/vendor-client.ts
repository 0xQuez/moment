// Moment — local vendor loader for the two self-hosted browser bundles.
//
// p5 (visuals) and Tone (audio) ship as pinned files in `public/vendor/` (see
// docs/vendor-pins.json). They are injected from our own origin as classic <script> tags:
// no CDN, no remote URL, and nothing is requested until a client component asks for it.
// One shared promise per file means concurrent callers (the page shell prefetch and the canvas)
// await the same request.
//
// p5's own translation loader is disabled in the pinned build: upstream p5 2.4.0 fetches a
// translation JSON from a third-party host at bundle evaluation whenever its browser-storage
// cache is empty — including every private-mode or storage-blocked browser. `scripts/sync-vendor.mjs`
// applies the documented patch in `vendor-patches/p5-2.4.0-disable-runtime-translations.json`
// and pins the resulting checksum, so the bundle never touches the network for i18n and does
// not depend on storage being available. p5 keeps its built-in English messages.

export type VendorKey = 'p5' | 'Tone';

const VENDOR_SRC: Record<VendorKey, string> = {
  p5: '/vendor/p5.min.js',
  Tone: '/vendor/Tone.js',
};

const pending = new Map<VendorKey, Promise<void>>();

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
