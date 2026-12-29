// Moment — the trusted-input rule for anything that turns a click or a key into sound.
//
// SPEC: no sound before a user gesture. Browsers only grant autoplay activation from a real
// (`isTrusted`) user event — a script-dispatched `keydown` on a timer, or `element.click()` from
// page code, is not one — so the app must not start the score on it either, even where a browser's
// autoplay policy would let the sound through.
//
// The same rule is applied at every entry point, in one place each:
//
//   - the pre-hydration bootstrap (src/lib/first-gesture.js, `event.isTrusted === true`);
//   - the two score controllers' document gesture listeners (vinyl-bar.js, cathedral.js);
//   - the explicit controls — mute/unmute, play/stop replay, `Try sound again`.
//
// React handlers receive a synthetic event: the browser's own event is at `nativeEvent`.

interface TrustShape {
  isTrusted?: boolean;
  nativeEvent?: { isTrusted?: boolean };
}

/**
 * True only for a real user event. Accepts a React synthetic event or a native DOM event, and is
 * false for anything else (a missing event, a script-dispatched event, `isTrusted` undefined).
 */
export function isTrustedInput(event: TrustShape | null | undefined): boolean {
  if (!event) return false;
  const native = event.nativeEvent ?? event;
  return native.isTrusted === true;
}

export default isTrustedInput;
