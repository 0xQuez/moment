'use client';

import { useEffect } from 'react';

import { loadVendor } from '@/lib/vendor-client';

/**
 * Warms the two self-hosted browser bundles from our own origin as soon as the shell mounts:
 * p5 first (the artwork needs it), Tone right behind it (the score only builds on a gesture).
 * Both are local files under `/vendor/` — nothing is fetched from a CDN. A failure here never
 * blocks the frame-0 layout; the canvas and the audio retry on their own.
 */
export function VendorScripts() {
  useEffect(() => {
    loadVendor('p5').catch(() => {
      // The vinyl + Retry path owns the error surface for a failed visual bundle.
    });
    loadVendor('Tone').catch(() => {
      // Audio failure alone never prevents the art from being revealed or posted.
    });
  }, []);

  return null;
}
