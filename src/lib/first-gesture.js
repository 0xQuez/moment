// Moment — the inline first-gesture bootstrap for `/`.
//
// `/` is server-rendered: the message textarea is visible and typable at frame 0, before any Next
// client chunk has arrived. A visitor's first trusted gesture can land in that window, and it has
// to count as the activation for the score: browsers unlock Web Audio per gesture, and an event
// that fired before the audio controller existed cannot be replayed from a later frame.
//
// `installFirstGesture()` is serialized into an inline <script> in the server HTML by
// `firstGestureBootstrapScript()`, so it runs at HTML parse time with no extra request and no
// dependency on the client bundle. The body is plain ES5 that touches nothing outside its two
// arguments, because the built (minified) source is what gets inlined.
//
// On the first trusted gesture it:
//
//   1. records the gesture (`kind`, `at`) — the audio controller treats that record as the
//      remembered activation (`attachGestureUnlock()` -> `earlyGesture` in vinyl-bar.js);
//   2. creates one AudioContext and calls `resume()` inside the gesture itself, which is the only
//      moment a browser is guaranteed to allow it. The controller hands this context to Tone
//      (`Tone.setContext`) when the score starts, so the deferred start needs no second gesture;
//   3. stays bound until the controller takes over (`take()`), so if the first event was not
//      enough on this browser (an iOS tap that only grants activation at touchend, say) the next
//      real gesture retries the resume of that same context.
//
// No gesture is ever manufactured: only `event.isTrusted === true` counts, and a page with no
// gesture creates no AudioContext and plays nothing. A browser that refuses to create or resume
// the context inside the gesture still gets the recorded intent — the controller then tries the
// deferred resume, and if that is rejected or stalls (3 s watchdog in vinyl-bar.js) the next
// trusted gesture starts the score. Those are the browser-policy limits, documented in the README.

export const FIRST_GESTURE_KEY = '__MOMENT_FIRST_GESTURE__';
export const FIRST_GESTURE_EVENTS = ['pointerdown', 'keydown', 'touchend'];

/**
 * Install the bootstrap on a window/document pair. Runs in the browser from the inline script and
 * in Node tests against fakes. Returns the state object stored at `window.__MOMENT_FIRST_GESTURE__`
 * (`null` when there is nothing to attach to).
 */
export function installFirstGesture(win, doc) {
  if (!win || !doc || typeof doc.addEventListener !== 'function') return null;

  var KEY = '__MOMENT_FIRST_GESTURE__';
  var EVENTS = ['pointerdown', 'keydown', 'touchend'];

  if (win[KEY]) return win[KEY];

  var state = {
    /** `pointerdown` | `keydown` | `touchend` for the first trusted gesture; '' until one happens. */
    kind: '',
    /** `Date.now()` of that gesture; 0 until one happens. */
    at: 0,
    /** The context created inside the gesture, so the deferred score can start in it. */
    context: null,
    contextState: '',
    /** Why no context could be created, for diagnostics only. */
    error: '',
    /** True once the audio controller has bound its own listeners and released ours. */
    taken: false,
    take: null,
  };
  var listening = false;

  function readContextState() {
    try {
      state.contextState = state.context ? state.context.state : '';
    } catch (error) {
      state.contextState = '';
    }
  }

  function unlock() {
    if (state.context) {
      readContextState();
      // Already running, or closed by the page: nothing to retry.
      if (state.contextState === 'running' || state.contextState === 'closed') return;
    } else {
      var Ctor = win.AudioContext || win.webkitAudioContext;
      if (typeof Ctor !== 'function') {
        state.error = 'no AudioContext in this browser';
        return;
      }
      try {
        state.context = new Ctor();
      } catch (error) {
        state.error = 'AudioContext refused: ' + String((error && error.name) || error);
        return;
      }
    }
    try {
      var pending = state.context.resume();
      if (pending && typeof pending.then === 'function') {
        pending.then(readContextState, readContextState);
      }
    } catch (error) {
      state.error = 'resume refused: ' + String((error && error.name) || error);
    }
    readContextState();
  }

  function onGesture(event) {
    // Only a real user gesture: a script-dispatched event is not activation and must not be
    // recorded as one.
    if (!event || event.isTrusted !== true) return;
    if (!state.at) {
      state.at = Date.now();
      state.kind = String(event.type || '');
    }
    unlock();
  }

  function bind() {
    if (listening) return;
    listening = true;
    for (var i = 0; i < EVENTS.length; i++) {
      doc.addEventListener(EVENTS[i], onGesture, { capture: true, passive: true });
    }
  }

  function unbind() {
    if (!listening) return;
    listening = false;
    for (var i = 0; i < EVENTS.length; i++) {
      doc.removeEventListener(EVENTS[i], onGesture, true);
    }
  }

  /**
   * Hand over to the audio controller: stop listening, and return the recorded gesture (or `null`
   * when no trusted gesture has happened yet). Single-shot: the record is cleared as it is handed
   * over, so a later page view in the same document (client-side navigation back to `/`) can never
   * adopt an old gesture and start the score without one of its own.
   */
  state.take = function take() {
    unbind();
    state.taken = true;
    if (!state.at) return null;
    readContextState();
    var record = { kind: state.kind, at: state.at, context: state.context, contextState: state.contextState };
    state.at = 0;
    state.kind = '';
    state.context = null;
    state.contextState = '';
    state.error = '';
    return record;
  };

  win[KEY] = state;
  bind();
  return state;
}

/**
 * The inline `<script>` body for the server-rendered page. `installFirstGesture` is self-contained
 * (no imports, no closure references, ES5 only), so its own source is a valid script.
 */
export function firstGestureBootstrapScript() {
  return `(${installFirstGesture.toString()})(window, document);`;
}
