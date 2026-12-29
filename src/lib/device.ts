// Moment — device type detection (v1.1.0 input).
//
// Device type rejoined `raw_inputs` with the 2026-12-29 sound revision: it is a stored input
// (client-detected here, validated again on the server) and one of the eleven inputs in the
// sound-lane pick. It is detected from the user agent and the pointer/touch capability, never
// stored as anything more identifying than the three-word enum.

export type DeviceType = 'mobile' | 'tablet' | 'desktop';

const MOBILE_UA = /Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry/i;
const TABLET_UA = /iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i;

/**
 * Classify the current device. The user agent decides first (iPad, phone, tablet); a coarse
 * pointer with no mobile UA is a touch device, where the viewport width splits phone from tablet.
 * Anything else — including every server render and any headless desktop browser — is `desktop`.
 */
export function detectDeviceType(
  nav: { userAgent?: string; maxTouchPoints?: number } | undefined = typeof navigator === 'undefined' ? undefined : navigator,
  win: { innerWidth?: number; matchMedia?: (query: string) => { matches: boolean } } | undefined =
    typeof window === 'undefined' ? undefined : window,
): DeviceType {
  if (!nav) return 'desktop';
  const ua = typeof nav.userAgent === 'string' ? nav.userAgent : '';
  if (TABLET_UA.test(ua)) return 'tablet';
  if (MOBILE_UA.test(ua)) return 'mobile';

  const touchPoints = Number.isFinite(nav.maxTouchPoints) ? Number(nav.maxTouchPoints) : 0;
  const coarse = typeof win?.matchMedia === 'function' ? win.matchMedia('(pointer: coarse)').matches : false;
  if (coarse || touchPoints > 1) {
    const width = Number.isFinite(win?.innerWidth) ? Number(win?.innerWidth) : 1024;
    if (width < 600) return 'mobile';
    if (width <= 1024) return 'tablet';
  }
  // iPadOS 13+ reports a Macintosh UA with touch points; the touch check above already caught it
  // unless the viewport is wide, in which case it behaves as a tablet.
  if (/Macintosh/.test(ua) && touchPoints > 1) return 'tablet';
  return 'desktop';
}
