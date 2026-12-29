// Moment — the read-only browser diagnostics handle for a score (`window.__MOMENT_AUDIO__`).
//
// The headless checks read a score's state and output level from the page, so the page publishes
// a handle. That handle must never be the score controller itself: both controllers carry
// `attachGestureUnlock()`, `startFromGesture()`, `notifyToneReady()`, `holdSilent()`,
// `updateRecipe()`, `setMuted()`, `setDrumsOn()` / `freezeDrums()` / `resetDrumsGate()` and
// `dispose()`. Publishing a controller would let any same-origin script start the score without
// a gesture, release the replay's silent gate before the snapshot gate has passed, mute it, feed
// it a recipe or tear its graph down — all paths the app owns.
//
// `createAudioDiagnostics(controller)` returns a frozen object that carries ONLY the
// observational getters the controller implements, each closing over the controller so no
// reference to it escapes. `publishAudioDiagnostics(controller)` installs that object at
// `window.__MOMENT_AUDIO__` and returns a release function which removes the handle ONLY when it
// is still this instance's object: an unmounting or disposed player can therefore never clear a
// different, newer player's handle (two primed replays, a page unmount during a replay, ...).
//
// Every publication site in the app calls this module — `src/app/page.tsx` and both sites in
// `src/components/ReplayPlayer.tsx` — so the surface is the same for `/` and for replay, for the
// vinyl-bar (v1.1.0) score and for the cathedral (v1.0.0) score. Nothing else in `src/` writes
// the global (asserted by `tests/ui.test.mjs`).

/** The complete set of getters a published handle may carry. No setter or mutator is ever here. */
export const DIAGNOSTIC_GETTERS = [
  'getState', // idle | waiting | starting | running | failed | disposed
  'getLevel', // RMS of the last 256 post-limiter samples (0..1) — proves the score is sounding
  'getLane', // the lane being played (vinyl-bar only; absent on the cathedral score)
  'getDrumsOn', // the dwell drum gate as heard now (vinyl-bar only)
  'hasPendingIntent', // a trusted gesture is remembered and the score has not started (vinyl-bar only)
  'getRumbleLevel', // the thunderstorm swell envelope (vinyl-bar only)
  'getActivation', // how the score was activated + whether Tone adopted the early context (vinyl-bar only)
];

/** The global the handle lives on. The one name the app publishes. */
export const DIAGNOSTICS_GLOBAL = '__MOMENT_AUDIO__';

/**
 * A frozen object of the observational getters `controller` implements. The controller is held
 * only in these closures: `Object.keys` lists functions, and no property is the controller.
 */
export function createAudioDiagnostics(controller) {
  const handle = {};
  if (controller) {
    for (const name of DIAGNOSTIC_GETTERS) {
      const read = controller[name];
      if (typeof read !== 'function') continue;
      handle[name] = () => read.call(controller);
    }
  }
  return Object.freeze(handle);
}

/**
 * Publish the read-only handle for `controller` on `scope` (the window by default) and return the
 * release function. Releasing is identity-checked, so it only removes this instance's handle.
 */
export function publishAudioDiagnostics(controller, scope) {
  const target = scope || (typeof window === 'undefined' ? null : window);
  if (!target) return () => {};
  const handle = createAudioDiagnostics(controller);
  target[DIAGNOSTICS_GLOBAL] = handle;
  return function releaseAudioDiagnostics() {
    if (target[DIAGNOSTICS_GLOBAL] === handle) delete target[DIAGNOSTICS_GLOBAL];
  };
}
