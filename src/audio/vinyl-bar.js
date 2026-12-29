// Moment — the vinyl-bar score (sound v2, generator v1.1.0). Replaces the cathedral pad score
// for new moments; `cathedral.js` stays for the v1.0.0 records that were posted before the
// owner's 2026-12-29 revision.
//
// Synthesized with the self-hosted Tone.js bundle only (`window.Tone`, `/vendor/Tone.js`): no
// audio files, no impulse-response samples, no network. Every number comes from `recipe.sound`
// (built by src/engine/sound-v2.js), so a stored moment always sounds the same.
//
// The record (one of six lanes: soul jazz, jazz funk, city pop, mellow groove, soft house,
// boom-bap):
//
//   chords  PolySynth(FMSynth) Rhodes-ish          -> AutoFilter (wah / slow sweep) -> Reverb ┐
//   bell    quiet sine an octave up (full moon)    ──────────────────────────────────────────┤
//   bass    MonoSynth saw + lowpass envelope       ──────────────────────────────────────────┤
//   sub     sine an octave down (local midnight)   ──────────────────────────────────────────┼─> sumBus
//   drums   kick / snare / hat -> drumGate (dwell) ──────────────────────────────────────────┤     │
//   vinyl   pink-noise hiss + crackle pops         ──────────────────────────────────────────┘     v
//   rumble  brown noise -> lowpass (thunderstorm) ─────────────────────────────────────────────> wow
//                                                                                           -> flutter
//                                                                                     -> masterGain
//                                                                                     -> Limiter -> out
//
// Wow and flutter are two Vibrato stages on the summed groove bus (slow pitch wobble + fast
// shimmer) — the tape/record motion, not a cathedral tail. The drum gate is the ONLY thing
// time-on-page controls: `setDrumsOn(true)` fades the drum bus in over 1.2 s and nothing else
// moves (no re-seed, no lane change). Boom-bap and soft house are drum-native lanes, so their
// gate starts open; the other four lanes open it at the dwell threshold.
//
// Live updates (`updateRecipe`) swap the scheduled events and slew the continuous parameters, so
// typing never restarts the record. The reverb tail length is fixed when the score starts (the
// impulse response is re-rendered only then).

const RAMP_SEC = 0.25;
const MUTE_RAMP_SEC = 0.16;
const DRUM_FADE_SEC = 1.2;
const DEFAULT_LEVEL = 0.6;
const DEFAULT_BPM = 90;
const DEFAULT_REVERB_DECAY_SEC = 1.6;
const RUMBLE_LEVEL = 0.28;
const RUMBLE_TICK_MS = 50;
const RUMBLE_DEFAULT = { startSec: 0.2, endSec: 2.0, periodSec: 8 };
/** How long a deferred (outside-gesture) Tone.start() may stay pending before we fall back. */
const DEFERRED_START_TIMEOUT_MS = 3000;
/**
 * The inline pre-hydration bootstrap's global (src/lib/first-gesture.js). It records the first
 * trusted gesture and, inside that gesture, creates + resumes the AudioContext the deferred score
 * starts in.
 */
const EARLY_GESTURE_KEY = '__MOMENT_FIRST_GESTURE__';

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function finiteOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function dbToGain(db) {
  return 10 ** (db / 20);
}

/** MIDI number -> frequency in Hz (A4 = 440), so the night pitch multiplier can scale it. */
function midiToFreq(midi) {
  return 440 * 2 ** ((finiteOr(midi, 60) - 69) / 12);
}

function velocityPattern(list, length) {
  const out = [];
  for (let i = 0; i < length; i++) out.push(clamp(finiteOr(list && list[i], 0), 0, 1));
  return out;
}

/** Build the whole score graph against the current Tone context. Only called after Tone.start(). */
function buildGraph(T, sound) {
  const transport = typeof T.getTransport === 'function' ? T.getTransport() : T.Transport;
  const nodes = [];
  const keep = (node) => {
    nodes.push(node);
    return node;
  };

  const limiter = new T.Limiter(-1).toDestination();
  const masterGain = new T.Gain(0);
  masterGain.connect(limiter);
  // Output tap for diagnostics only (`getLevel()`): RMS of the last 256 samples after the limiter.
  const analyser = new T.Analyser({ type: 'waveform', size: 256 });
  limiter.connect(analyser);

  // Tape wow (slow) + flutter (fast) across the whole record.
  const wow = keep(new T.Vibrato({ frequency: 0.55, depth: 0.08, wet: 1, maxDelay: 0.06 }));
  const flutter = keep(new T.Vibrato({ frequency: 6.2, depth: 0.02, wet: 1, maxDelay: 0.02 }));
  const sumBus = keep(new T.Gain(1));
  sumBus.connect(wow);
  wow.connect(flutter);
  flutter.connect(masterGain);

  // Chords: FM electric piano through the filter/wah, into a short room. The tail length is the
  // versioned recipe's `reverb.decaySec` (fixed for the life of this graph; a later recipe change
  // slews only the wet level).
  const reverbDecay = clamp(finiteOr(sound && sound.reverb && sound.reverb.decaySec, DEFAULT_REVERB_DECAY_SEC), 0.1, 10);
  const reverb = keep(new T.Reverb({ decay: reverbDecay, preDelay: 0.02 }));
  reverb.wet.value = 0.18;
  reverb.connect(sumBus);

  const chordFilter = keep(
    new T.AutoFilter({
      frequency: 0.15,
      baseFrequency: 800,
      octaves: 1.4,
      depth: 0.6,
      filter: { type: 'lowpass', rolloff: -24, Q: 1.0 },
    }).start(),
  );
  const chordGain = keep(new T.Gain(0.9));
  chordFilter.connect(chordGain);
  chordGain.connect(reverb);

  const chordSynth = keep(
    new T.PolySynth(T.FMSynth, {
      maxPolyphony: 12,
      harmonicity: 2,
      modulationIndex: 5,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.008, decay: 1.0, sustain: 0.32, release: 1.6 },
      modulation: { type: 'sine' },
      modulationEnvelope: { attack: 0.01, decay: 0.45, sustain: 0.15, release: 0.6 },
    }),
  );
  chordSynth.connect(chordFilter);

  // Full-moon bell: a quiet sine an octave above the top chord note.
  const bellSynth = keep(
    new T.Synth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.01, decay: 1.4, sustain: 0.05, release: 1.2 },
    }),
  );
  const bellGain = keep(new T.Gain(0));
  bellSynth.connect(bellGain);
  bellGain.connect(sumBus);

  // Bass: saw through a lowpass envelope, then a sine sub for local midnight.
  const bassSynth = keep(
    new T.MonoSynth({
      oscillator: { type: 'sawtooth' },
      filter: { Q: 1.6, type: 'lowpass', rolloff: -24 },
      envelope: { attack: 0.006, decay: 0.28, sustain: 0.5, release: 0.22 },
      filterEnvelope: { attack: 0.003, decay: 0.2, sustain: 0.22, release: 0.3, baseFrequency: 110, octaves: 2.4 },
    }),
  );
  const bassGain = keep(new T.Gain(0.5));
  bassSynth.connect(bassGain);
  bassGain.connect(sumBus);

  const subSynth = keep(
    new T.Synth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.02, decay: 0.9, sustain: 0.2, release: 0.8 },
    }),
  );
  const subGain = keep(new T.Gain(0));
  subSynth.connect(subGain);
  subGain.connect(sumBus);

  // Drums behind the dwell gate.
  const drumGate = keep(new T.Gain(0));
  drumGate.connect(sumBus);

  const kick = keep(
    new T.MembraneSynth({
      pitchDecay: 0.028,
      octaves: 5,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.34, sustain: 0.01, release: 0.5 },
    }),
  );
  const kickGain = keep(new T.Gain(0.9));
  kick.connect(kickGain);
  kickGain.connect(drumGate);

  const snare = keep(
    new T.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.001, decay: 0.16, sustain: 0 },
    }),
  );
  const snareFilter = keep(new T.Filter({ type: 'bandpass', frequency: 1900, Q: 0.9 }));
  const snareGain = keep(new T.Gain(0.7));
  snare.connect(snareFilter);
  snareFilter.connect(snareGain);
  snareGain.connect(drumGate);

  const hat = keep(
    new T.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.045, sustain: 0 },
    }),
  );
  const hatFilter = keep(new T.Filter({ type: 'highpass', frequency: 7200, Q: 0.7 }));
  const hatGain = keep(new T.Gain(0.35));
  hat.connect(hatFilter);
  hatFilter.connect(hatGain);
  hatGain.connect(drumGate);

  // Vinyl surface: a quiet pink-noise hiss plus crackle pops from the stored 32-step pattern.
  const hissNoise = keep(new T.Noise({ type: 'pink' }).start());
  const hissFilter = keep(new T.Filter({ type: 'bandpass', frequency: 3400, Q: 0.4 }));
  const hissGain = keep(new T.Gain(0));
  hissNoise.connect(hissFilter);
  hissFilter.connect(hissGain);
  hissGain.connect(sumBus);

  const crackle = keep(
    new T.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.0005, decay: 0.014, sustain: 0 },
    }),
  );
  const crackleFilter = keep(new T.Filter({ type: 'bandpass', frequency: 2800, Q: 0.6 }));
  const crackleGain = keep(new T.Gain(0));
  crackle.connect(crackleFilter);
  crackleFilter.connect(crackleGain);
  crackleGain.connect(sumBus);

  // Thunderstorm rumble: brown noise through a lowpass, gated by the swell interval.
  const rumbleNoise = keep(new T.Noise({ type: 'brown' }).start());
  const rumbleFilter = keep(new T.Filter({ type: 'lowpass', frequency: 110, rolloff: -24, Q: 0.7 }));
  const rumbleGain = keep(new T.Gain(0));
  rumbleNoise.connect(rumbleFilter);
  rumbleFilter.connect(rumbleGain);
  rumbleGain.connect(sumBus);

  // Sequenced parts. Chord and bass sit on the 8th grid (4 bars = 32 steps); drums on the 16th
  // grid (1 bar = 16 steps); crackle on the 32nd grid (1 bar = 32 steps).
  const chordSeq = keep(
    new T.Sequence((time, entry) => {
      if (!entry) return;
      chordSynth.triggerAttackRelease(entry.notes, '4n', time, entry.velocity);
      if (entry.bellNote) bellSynth.triggerAttackRelease(entry.bellNote, '2n', time, entry.bellVelocity);
    }, [], '8n'),
  );
  const bassSeq = keep(
    new T.Sequence((time, entry) => {
      if (!entry) return;
      bassSynth.triggerAttackRelease(entry.note, entry.dur, time, entry.velocity);
      if (entry.subNote) subSynth.triggerAttackRelease(entry.subNote, '2n', time, entry.subVelocity);
    }, [], '8n'),
  );
  const kickSeq = keep(
    new T.Sequence((time, velocity) => {
      if (velocity > 0) kick.triggerAttackRelease('C1', '8n', time, velocity);
    }, [], '16n'),
  );
  const snareSeq = keep(
    new T.Sequence((time, velocity) => {
      if (velocity > 0) snare.triggerAttackRelease('16n', time, velocity);
    }, [], '16n'),
  );
  const hatSeq = keep(
    new T.Sequence((time, velocity) => {
      if (velocity > 0) hat.triggerAttackRelease('32n', time, velocity);
    }, [], '16n'),
  );
  const crackleSeq = keep(
    new T.Sequence((time, velocity) => {
      if (velocity > 0) crackle.triggerAttackRelease(0.012, time, velocity);
    }, [], '32n'),
  );

  const sequences = [chordSeq, bassSeq, kickSeq, snareSeq, hatSeq, crackleSeq];

  transport.bpm.value = DEFAULT_BPM;
  transport.swing = 0.12;
  transport.swingSubdivision = '8n';
  transport.stop();

  const graph = {
    transport,
    limiter,
    analyser,
    masterGain,
    sumBus,
    wow,
    flutter,
    reverb,
    chordFilter,
    chordGain,
    chordSynth,
    bellSynth,
    bellGain,
    bassSynth,
    bassGain,
    subSynth,
    subGain,
    drumGate,
    kick,
    snare,
    hat,
    hissGain,
    crackleGain,
    rumbleGain,
    chordSeq,
    bassSeq,
    kickSeq,
    snareSeq,
    hatSeq,
    crackleSeq,
    sequences,
    nodes,
    masterLevel: DEFAULT_LEVEL,
    sound: sound || null,
    startedAtSec: 0,
  };
  return graph;
}

function disposeGraph(graph) {
  if (!graph) return;
  const dispose = (node) => {
    try {
      if (node && typeof node.stop === 'function') node.stop();
    } catch {
      // An event that never started is fine to stop twice.
    }
    try {
      if (node && typeof node.dispose === 'function') node.dispose();
    } catch {
      // A node already torn down by Tone is fine.
    }
  };
  graph.sequences.forEach((seq) => {
    try {
      seq.stop();
      seq.dispose();
    } catch {
      // ignore
    }
  });
  try {
    graph.transport.stop();
  } catch {
    // ignore
  }
  const settled = new Set(graph.sequences);
  graph.nodes
    .slice()
    .reverse()
    .forEach((node) => {
      if (settled.has(node)) return;
      dispose(node);
    });
  [graph.masterGain, graph.limiter, graph.analyser].forEach(dispose);
}

/**
 * Create the vinyl-bar score controller. Nothing touches the Web Audio API until
 * `startFromGesture()` runs inside a trusted event (or the gesture listeners installed by
 * `attachGestureUnlock()` fire). Same surface as the cathedral controller so the pages can swap
 * between them by generator version, plus `setDrumsOn()` / `freezeDrums()` for the dwell gate
 * and `notifyToneReady()` / `holdSilent()` for slow bundles and the replay gate.
 *
 * Activation intent is never dropped while the Tone bundle loads: a trusted gesture recorded
 * before `window.Tone` exists is retried once when the bundle arrives (browsers keep "sticky"
 * activation for that), and only a browser that actually rejects or stalls that deferred unlock
 * falls back to the next trusted gesture. No gesture is ever manufactured and no prompt is shown.
 *
 * The same holds for a gesture made before the controller existed at all — the server-rendered
 * page answers the first gesture while the client chunks are still in flight. The inline bootstrap
 * in `src/lib/first-gesture.js` records it and, inside that gesture, creates and resumes the
 * AudioContext the score starts in; `attachGestureUnlock()` takes both over (adopting the context
 * through `Tone.setContext`) so the deferred start needs no second gesture.
 *
 * `getTimelineSeconds` (optional) is the shared visual clock: the thunderstorm swell reads the
 * same `t` the canvas paints, so a replay that starts from a nonzero `snapshot_t` swells in phase.
 */
export function createVinylBarAudio(options = {}) {
  const timelineSeconds =
    options && typeof options.getTimelineSeconds === 'function' ? options.getTimelineSeconds : null;
  let Tone = null;
  let graph = null;
  let recipe = null;
  /** 'idle' | 'waiting' | 'starting' | 'running' | 'failed' | 'disposed' */
  let state = 'idle';
  let muted = false;
  let listenersBound = false;
  let startPromise = null;
  let rumbleTimer = null;
  let lastError = null;
  /** null = follow the recipe's dwell gate; true/false = the live page's dwell timer said so. */
  let manualDrums = null;
  let drumsOn = false;
  /** A trusted gesture asked for sound while Tone was still loading; the bundle retries once. */
  let pendingIntent = false;
  /** Bumped per attempt so a superseded (timed out / disposed) start can never build a second graph. */
  let attemptToken = 0;
  /** Replay gate: the context is unlocked at the tap but output stays at zero until the gate passes. */
  let outputHeld = false;
  /** Posted confirmation: the stored record's gate owns the drums; the live timer is over. */
  let drumsLocked = false;
  /** `{ kind, at }` of a trusted gesture that happened before this controller existed. */
  let earlyGesture = null;
  /** The AudioContext the inline bootstrap created + resumed inside that gesture, if it could. */
  let earlyContext = null;
  let earlyContextUsed = false;
  let earlyContextAdopted = false;
  const rumble = { enabled: false, spec: null, level: 0 };

  function getTone() {
    if (!Tone && typeof window !== 'undefined') {
      // Tone's UMD bundle assigns a namespace object (`window.Tone.start`, `.Reverb`, …), not a function.
      const candidate = window.Tone;
      if (candidate && typeof candidate.start === 'function') Tone = candidate;
    }
    return Tone;
  }

  // ---------- first-gesture unlock ----------

  function onGesture(event) {
    // Only a real user gesture: a script-dispatched pointerdown/keydown is not activation and must
    // not start the score (SPEC: no sound before a user gesture), even where the browser's autoplay
    // policy would let it play. The pre-hydration bootstrap rejects the same events the same way.
    if (!event || event.isTrusted !== true) return;
    startFromGesture();
  }

  function bindGesture() {
    if (listenersBound || typeof document === 'undefined') return;
    listenersBound = true;
    document.addEventListener('pointerdown', onGesture, { passive: true, capture: true });
    document.addEventListener('keydown', onGesture, { passive: true, capture: true });
  }

  function unbindGesture() {
    if (!listenersBound || typeof document === 'undefined') return;
    listenersBound = false;
    document.removeEventListener('pointerdown', onGesture, { capture: true });
    document.removeEventListener('keydown', onGesture, { capture: true });
  }

  /**
   * A trusted gesture that happened before this controller existed — the SSR page was visible
   * and the client chunks had not arrived yet — is the same activation as one heard by
   * `bindGesture()`. The inline bootstrap (src/lib/first-gesture.js) recorded it, and where the
   * browser allowed it, created and resumed an AudioContext inside the gesture. `take()` releases
   * the bootstrap's listeners; the recorded context is handed to Tone when the score starts, so
   * the deferred start needs no second gesture. No gesture is manufactured here: the record only
   * exists when a real user event was delivered.
   */
  function adoptEarlyGesture() {
    if (earlyGesture || typeof window === 'undefined') return;
    const early = window[EARLY_GESTURE_KEY];
    if (!early || typeof early.take !== 'function') return;
    let record = null;
    try {
      record = early.take();
    } catch {
      record = null;
    }
    // `take()` always releases the bootstrap; with no gesture yet, `bindGesture()` owns the next.
    if (!record) return;
    earlyGesture = { kind: String(record.kind || ''), at: Number(record.at) || 0 };
    earlyContext = record.context && typeof record.context.resume === 'function' ? record.context : null;
    if (!canStart()) return;
    // Same remembered-intent path as a gesture made while the Tone bundle loads: the score starts
    // as soon as Tone is here, on the outside-gesture path with its watchdog.
    pendingIntent = true;
    state = 'waiting';
    notifyToneReady();
  }

  /**
   * Give Tone the context the pre-hydration gesture unlocked. That context was created and
   * resumed inside the trusted event, so it is already running and needs no further activation;
   * Tone builds its graph in it. One attempt only — on failure Tone keeps its own context and the
   * usual deferred/next-gesture fallback applies.
   */
  function adoptEarlyContext(T) {
    if (!earlyContext || earlyContextUsed) return false;
    earlyContextUsed = true;
    try {
      if (typeof T.setContext !== 'function' || typeof T.Context !== 'function') return false;
      if (earlyContext.state === 'closed') return false;
      T.setContext(new T.Context({ context: earlyContext }));
      earlyContextAdopted = true;
      return true;
    } catch (error) {
      lastError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      return false;
    }
  }

  function currentSound() {
    return recipe && recipe.sound ? recipe.sound : null;
  }

  function canStart() {
    return !muted && state !== 'running' && state !== 'starting' && state !== 'disposed';
  }

  function runStart(T, fromGesture) {
    state = 'starting';
    const token = (attemptToken += 1);
    let watchdog = null;
    if (!fromGesture) {
      // Outside the gesture the browser may allow resume() (sticky activation) or keep the
      // promise pending forever. If it has not settled by the deadline, fall back to a gesture.
      watchdog = setTimeout(() => {
        if (token !== attemptToken || state !== 'starting') return;
        pendingIntent = false;
        lastError = 'audio unlock did not resolve outside a gesture';
        state = 'failed';
      }, DEFERRED_START_TIMEOUT_MS);
    }
    const settleWatchdog = () => {
      if (watchdog) {
        clearTimeout(watchdog);
        watchdog = null;
      }
    };
    startPromise = (async () => {
      let built = null;
      try {
        // A context unlocked by a pre-hydration gesture is adopted before Tone touches audio, so
        // the resume below runs in the context that is already running.
        adoptEarlyContext(T);
        await T.start(); // first await: resume() runs inside the gesture event when there is one
        if (token !== attemptToken || state === 'disposed') {
          settleWatchdog();
          return;
        }
        built = buildGraph(T, currentSound());
        await built.reverb.ready;
        if (token !== attemptToken || state === 'disposed') {
          settleWatchdog();
          disposeGraph(built);
          return;
        }
        settleWatchdog();
        graph = built;
        graph.startedAtSec = performance.now() / 1000;
        state = 'running';
        pendingIntent = false;
        applySound(currentSound(), true);
        // Start the transport from zero with every part running.
        graph.transport.stop();
        graph.sequences.forEach((seq) => seq.start(0));
        graph.transport.start();
        applyDrums(currentSound(), false);
        graph.masterGain.gain.value = 0;
        graph.masterGain.gain.rampTo(muted || outputHeld ? 0 : graph.masterLevel, MUTE_RAMP_SEC);
        unbindGesture();
      } catch (error) {
        settleWatchdog();
        if (token !== attemptToken) return;
        if (built) disposeGraph(built);
        graph = null;
        startPromise = null;
        // This attempt is over: the browser rejected it (or it failed while building). The
        // gesture listeners stay bound, so the next trusted activation retries.
        pendingIntent = false;
        lastError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        state = state === 'disposed' ? 'disposed' : 'failed';
      }
    })();
  }

  /**
   * Attempt to start the score. Called from inside a trusted gesture event (the gesture
   * listeners, the unmute click, a replay tap). If Tone is still loading the intent is remembered
   * and retried once by `notifyToneReady()` / `updateRecipe()`.
   */
  function startFromGesture() {
    if (!canStart()) return;
    const T = getTone();
    if (!T) {
      // Tone has not finished loading: remember the trusted activation, do not drop it.
      pendingIntent = true;
      state = 'waiting';
      return;
    }
    pendingIntent = false;
    runStart(T, true);
  }

  /**
   * The Tone bundle just became available. A gesture recorded while it loaded still counts as
   * activation (sticky activation in Chromium; other browsers may reject or stall the deferred
   * resume, in which case the next trusted gesture retries). No-op when there is no such intent.
   */
  function notifyToneReady() {
    if (muted || state === 'running' || state === 'starting' || state === 'disposed') return;
    if (!pendingIntent) return;
    const T = getTone();
    if (!T) return;
    runStart(T, false);
  }

  // ---------- thunderstorm rumble (one sine-squared swell per 8 s cycle) ----------

  function tickRumble() {
    if (!graph || state !== 'running' || !rumble.enabled) return;
    const spec = rumble.spec || RUMBLE_DEFAULT;
    const period = Math.max(1, finiteOr(spec.periodSec, RUMBLE_DEFAULT.periodSec));
    const start = finiteOr(spec.startSec, RUMBLE_DEFAULT.startSec);
    const end = finiteOr(spec.endSec, RUMBLE_DEFAULT.endSec);
    const offset = finiteOr(spec.phaseOffsetSec, 0);
    // The swell follows the shared visual clock when the page provides one (the canvas `t`), so
    // a live replay that starts at a nonzero snapshot_t swells in the same phase as its flash.
    let timeline = performance.now() / 1000 - graph.startedAtSec;
    if (timelineSeconds) {
      const frameT = Number(timelineSeconds());
      if (Number.isFinite(frameT)) timeline = frameT;
    }
    const q = (((timeline + offset) % period) + period) % period;
    let env = 0;
    if (end > start && q >= start && q <= end) {
      const u = (q - start) / (end - start);
      env = Math.sin(Math.PI * u) ** 2;
    }
    const target = env * RUMBLE_LEVEL;
    if (Math.abs(target - rumble.level) > 0.008) {
      rumble.level = target;
      graph.rumbleGain.gain.rampTo(target, 0.09);
    }
  }

  function setRumble(enabled, spec) {
    rumble.enabled = enabled;
    rumble.spec = spec || null;
    if (enabled) {
      if (!rumbleTimer) rumbleTimer = setInterval(tickRumble, RUMBLE_TICK_MS);
    } else {
      if (rumbleTimer) {
        clearInterval(rumbleTimer);
        rumbleTimer = null;
      }
      rumble.level = 0;
      if (graph && state === 'running') graph.rumbleGain.gain.rampTo(0, 0.4);
    }
  }

  // ---------- the dwell gate (drums only) ----------

  function applyDrums(sound, immediate) {
    const gate = sound && sound.dwell ? sound.dwell : { drumsOn: false };
    const desired = manualDrums === null ? !!gate.drumsOn : manualDrums;
    drumsOn = desired;
    if (graph && state === 'running') {
      graph.drumGate.gain.rampTo(desired ? 1 : 0, DRUM_FADE_SEC);
    }
  }

  // ---------- recipe -> scheduled events + continuous parameters ----------

  function applySound(sound, immediate) {
    const g = graph;
    if (!g || state !== 'running' || !sound) return;
    const glide = immediate ? 0.08 : RAMP_SEC;
    g.sound = sound;
    // Night pitch: design-spec §2 scales the base score's frequencies (2/3 at deep night).
    const night = sound.night || {};
    const pitch = clamp(finiteOr(night.pitchMultiplier, 1), 0.25, 4);

    // Tempo and swing.
    g.transport.bpm.rampTo(clamp(finiteOr(sound.tempoBpm, DEFAULT_BPM), 40, 200), 0.4);
    g.transport.swing = clamp(finiteOr(sound.swing, 0.12), 0, 0.6);
    g.transport.swingSubdivision = '8n';

    // Rare accents.
    const rare = sound.rareEffects || {};
    const fullMoon = !!(rare.full_moon && rare.full_moon.enabled);
    const moonBell = (rare.full_moon && rare.full_moon.bell) || {};
    const bellSemitones = finiteOr(moonBell.semitones, 12);
    const bellDb = finiteOr(moonBell.gainDb, -22);
    g.bellGain.gain.rampTo(fullMoon ? dbToGain(bellDb) : 0, 0.4);

    const midnight = !!(rare.local_midnight && rare.local_midnight.enabled);
    const midnightSub = (rare.local_midnight && rare.local_midnight.subBass) || {};
    const subSemitones = finiteOr(midnightSub.semitones, -7);
    const subDb = finiteOr(midnightSub.gainDb, -10);
    g.subGain.gain.rampTo(midnight ? dbToGain(subDb) : 0, 0.4);

    const storm = rare.thunderstorm || null;
    setRumble(!!(storm && storm.enabled), storm && storm.rumble ? storm.rumble : RUMBLE_DEFAULT);

    // Scheduled parts: chords (4 bars x 8 steps), bass (4 bars x 8 steps), drums (1 bar x 16),
    // crackle (1 bar x 32). Events are replaced in place; the transport never restarts. Pitched
    // voices take frequencies (Hz) so the recipe's night pitch multiplier applies exactly.
    const chords = Array.isArray(sound.chords) ? sound.chords : [];
    const chordSteps = Array.isArray(sound.chordSteps) ? sound.chordSteps : [];
    const chordEvents = [];
    for (let bar = 0; bar < 4; bar++) {
      const chord = chords.length ? chords[bar % chords.length] : null;
      const notes = chord && Array.isArray(chord.midi) ? chord.midi.map((m) => midiToFreq(m) * pitch) : [];
      const topMidi = chord && Array.isArray(chord.midi) && chord.midi.length ? chord.midi[chord.midi.length - 1] : null;
      for (let step = 0; step < 8; step++) {
        chordEvents.push(
          chord && chordSteps[step]
            ? {
                notes,
                velocity: step === 0 ? 0.78 : 0.66,
                bellNote: fullMoon && topMidi !== null ? midiToFreq(topMidi + bellSemitones) * pitch : null,
                bellVelocity: 0.5,
              }
            : null,
        );
      }
    }
    g.chordSeq.events = chordEvents;

    const bassSource = sound.bass && Array.isArray(sound.bass.events) ? sound.bass.events : [];
    const bassEvents = [];
    for (let i = 0; i < 32; i++) {
      const entry = bassSource[i];
      bassEvents.push(
        entry
          ? {
              note: midiToFreq(entry.midi) * pitch,
              dur: entry.dur || '8n',
              velocity: clamp(finiteOr(entry.velocity, 0.8), 0, 1),
              subNote: midnight && i % 8 === 0 ? midiToFreq(entry.midi + subSemitones) * pitch : null,
              subVelocity: 0.6,
            }
          : null,
      );
    }
    g.bassSeq.events = bassEvents;

    const drums = sound.drums || {};
    g.kickSeq.events = velocityPattern(drums.kick, 16);
    g.snareSeq.events = velocityPattern(drums.snare, 16);
    g.hatSeq.events = velocityPattern(drums.hat, 16);

    const vinyl = sound.vinyl || {};
    const crackleSteps = Array.isArray(vinyl.crackleSteps) ? vinyl.crackleSteps : [];
    const crackleEvents = [];
    for (let i = 0; i < 32; i++) crackleEvents.push(clamp(finiteOr(crackleSteps[i], 0), 0, 1));
    g.crackleSeq.events = crackleEvents;

    // Wah / filter motion.
    const wah = sound.wah || {};
    g.chordFilter.baseFrequency = clamp(finiteOr(wah.baseHz, 800), 120, 8000);
    g.chordFilter.octaves = clamp(finiteOr(wah.octaves, 1.4), 0.2, 4);
    g.chordFilter.depth.rampTo(clamp(finiteOr(wah.depth, 0.6), 0, 1), glide);
    g.chordFilter.frequency.rampTo(clamp(finiteOr(wah.rateHz, 0.15), 0.02, 4), glide);
    try {
      g.chordFilter.filter.Q.rampTo(clamp(finiteOr(wah.resonance, 1), 0.2, 8), glide);
    } catch {
      // A filter whose Q is not a Param keeps its construction value.
    }

    // Vinyl bed + wow/flutter.
    g.hissGain.gain.rampTo(clamp(finiteOr(vinyl.hissLevel, 0.02), 0, 0.3), 0.4);
    g.crackleGain.gain.rampTo(clamp(finiteOr(vinyl.crackleLevel, 0.1), 0, 0.6), 0.4);
    g.wow.frequency.rampTo(clamp(finiteOr(vinyl.wowRateHz, 0.5), 0.1, 3), 0.4);
    g.wow.depth.rampTo(clamp(finiteOr(vinyl.wowDepth, 0.08), 0, 0.6), 0.4);
    g.flutter.frequency.rampTo(clamp(finiteOr(vinyl.flutterRateHz, 6.2), 1, 16), 0.4);
    g.flutter.depth.rampTo(clamp(finiteOr(vinyl.flutterDepth, 0.02), 0, 0.3), 0.4);

    // Room + output level.
    const reverb = sound.reverb || {};
    g.reverb.wet.rampTo(clamp(finiteOr(reverb.wet, 0.18), 0, 0.8), 0.4);
    g.masterLevel = clamp(finiteOr(sound.level, DEFAULT_LEVEL), 0.1, 1);
    g.masterGain.gain.rampTo(muted || outputHeld ? 0 : g.masterLevel, MUTE_RAMP_SEC);

    applyDrums(sound, immediate);
  }

  function applyOutput() {
    if (graph && state === 'running') {
      graph.masterGain.gain.rampTo(muted || outputHeld ? 0 : graph.masterLevel, MUTE_RAMP_SEC);
    }
  }

  return {
    /** Bind passive one-time gesture listeners (pointerdown + keydown) that unlock the audio. */
    attachGestureUnlock() {
      bindGesture();
      adoptEarlyGesture();
    },

    /**
     * How the score was activated, for diagnostics and tests: `early` is true when the activation
     * was a trusted gesture made before the page hydrated, `contextAdopted` when that gesture's
     * AudioContext is the one Tone is playing in.
     */
    getActivation() {
      let contextState = null;
      if (earlyContext) {
        try {
          contextState = earlyContext.state;
        } catch {
          contextState = null;
        }
      }
      return {
        early: earlyGesture !== null,
        kind: earlyGesture ? earlyGesture.kind : null,
        at: earlyGesture ? earlyGesture.at : 0,
        contextAdopted: earlyContextAdopted,
        contextState,
      };
    },

    /** Start from inside a trusted event (e.g. the unmute click). Honours the mute state. */
    startFromGesture,

    /** The Tone bundle is in: retry a gesture that was recorded while it was still loading. */
    notifyToneReady,

    /**
     * Hold the output at zero without touching the context (replay unlocks at the tap, then only
     * lets sound through once the snapshot gate has passed). Releasing ramps in over 160 ms.
     */
    holdSilent(hold) {
      outputHeld = !!hold;
      applyOutput();
    },

    /** Feed the latest recipe; events swap in place and continuous parameters slew. */
    updateRecipe(nextRecipe) {
      recipe = nextRecipe || null;
      if (state === 'running' && graph) applySound(currentSound(), false);
      else if (pendingIntent) notifyToneReady();
    },

    /**
     * The live dwell timer: drums fade in at the threshold and stay on for this session.
     * Only the drum gate moves — the lane, the chords and the seed are untouched.
     */
    setDrumsOn(on) {
      if (drumsLocked) return;
      manualDrums = !!on;
      if (graph && state === 'running') applyDrums(currentSound(), false);
    },

    /**
     * The moment is posted: the saved record's effective gate owns the drums from here and the
     * live timer's override is dropped. `gateOn` pins the gate captured at the Post click;
     * omitted, the current recipe's stored gate is used.
     */
    freezeDrums(gateOn) {
      drumsLocked = true;
      manualDrums = typeof gateOn === 'boolean' ? gateOn : null;
      if (graph && state === 'running') applyDrums(currentSound(), false);
    },

    /** Hand the drum gate back to the recipe (used when the reveal restarts after a retry). */
    resetDrumsGate() {
      drumsLocked = false;
      manualDrums = null;
      if (graph && state === 'running') applyDrums(currentSound(), false);
    },

    getDrumsOn() {
      return drumsOn;
    },

    /** Ramp out/in over 160 ms. Audio keeps running while muted so unmute is instant. */
    setMuted(nextMuted) {
      muted = !!nextMuted;
      applyOutput();
    },

    isMuted() {
      return muted;
    },

    getState() {
      return state;
    },

    /** True while a trusted gesture is remembered and the score has not started yet. */
    hasPendingIntent() {
      return pendingIntent;
    },

    /** The thunderstorm swell's current envelope (diagnostics + tests; 0 when no storm). */
    getRumbleLevel() {
      return rumble.level;
    },

    /** The last start failure, for diagnostics only (state is what callers act on). */
    getLastError() {
      return lastError;
    },

    /** The lane this score is currently playing (diagnostics + tests). */
    getLane() {
      const sound = graph && graph.sound ? graph.sound : currentSound();
      return sound ? sound.lane : null;
    },

    /** RMS of the last 256 output samples (0..1) — proves the score is actually sounding. */
    getLevel() {
      if (!graph || state !== 'running') return 0;
      try {
        const frame = graph.analyser.getValue();
        if (!frame || typeof frame.length !== 'number' || frame.length === 0) return 0;
        let sum = 0;
        for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
        return Math.sqrt(sum / frame.length);
      } catch {
        return 0;
      }
    },

    /** Stop everything, clear timers, release every node and the gesture listeners. */
    dispose() {
      state = 'disposed';
      // Cancel any attempt still awaiting Tone.start() or the reverb render.
      attemptToken += 1;
      pendingIntent = false;
      unbindGesture();
      if (rumbleTimer) {
        clearInterval(rumbleTimer);
        rumbleTimer = null;
      }
      rumble.enabled = false;
      if (graph) {
        disposeGraph(graph);
        graph = null;
      }
      Tone = null;
      recipe = null;
      manualDrums = null;
    },
  };
}
