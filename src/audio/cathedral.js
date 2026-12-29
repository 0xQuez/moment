// Moment — the synthesized cathedral score (design-spec §2, §3; PLAN Q4/Q11; research-pins §1.3).
//
// Purely synthesized with the self-hosted Tone.js bundle (`window.Tone`, loaded from
// /vendor/Tone.js): no audio files, no impulse-response samples, no network. Every number comes
// from `recipe.audio` (built by gen-v1.js), so a stored moment always sounds the same.
//
// Graph (built once, after the first trusted gesture):
//
//   drone:  3 detuned oscillators -> lowpass (slow LFO) ─────────────────────────┐
//   pads:   4 layers x 3 voices -> lowpass -> pulse gain (±1.2 dB @ pulseBpm)    ├─> premaster
//           -> breath gain (slow swell, 1.3x slower at night) ─────────────────┤      │
//   choir:  pink noise -> 3 parallel bandpass formants -> tremolo gain ─────────┤      v
//   accents: full-moon shimmer, local-midnight deep fifth, storm rumble ────────┘   Tone.Reverb
//                                                                                         │
//                                                        masterGain (mute ramp) -> Limiter -> out
//
// Day/night (recipe.audio.nightPitchMultiplier, tempoMultiplier) shifts every pitch toward 2/3
// and slows the swell/envelope pace toward 1.3x. The typing rhythm (recipe.audio.pulseBpm) drives
// the ±1.2 dB swell of the pad bus — its rate carries no day/night multiplier (design-spec §3).
//
// Live updates (`updateRecipe`) slew continuous parameters over 160 ms; the reverb tail length is
// re-rendered only 400 ms after typing settles, because `Tone.Reverb` regenerates its impulse
// response whenever `decay` changes.

const MASTER_LEVEL = 0.55;
const RAMP_SEC = 0.16;
const MUTE_RAMP_SEC = 0.16;
const DEFAULT_DECAY_SEC = 4;
const REVERB_PREDELAY_SEC = 0.04;
const REVERB_DECAY_DEBOUNCE_MS = 400;
const REVERB_DECAY_EPSILON_SEC = 0.3;

const DETUNE_CENTS = [-7, 4, 9];
const DRONE_GAINS = [0.085, 0.05, 0.045];
const DRONE_PACE_HZ = 0.035;
/** The drone's lowpass sweeps base -> base * 2^1.4 slowly (28 s per cycle at tempo 1). */
const DRONE_SWEEP_OCTAVES = 1.4;
const DRONE_BASE_DAY_HZ = 520;
const DRONE_BASE_NIGHT_HZ = 260;
const PULSE_SWELL_DB = 1.2;

const PAD_VOICE_FRACTIONS = [0, 0.5, 1];
const PAD_VOICE_GAINS = [0.055, 0.042, 0.03];
const PAD_LAYER_ROOTS = [0, 12, 7, 19]; // semitones above the night-scaled root
const PAD_LAYER_GAINS = [0.9, 0.62, 0.5, 0.34];
const PAD_LAYER_TYPES = ['sine', 'triangle', 'triangle', 'sawtooth'];
const BREATH_PACE_HZ = 0.055;
const BREATH_SWELL_RATIO = 0.1;

const FORMANT_FREQS = [620, 1080, 2650];
const FORMANT_Q = [7, 9, 11];
const FORMANT_GAINS = [0.6, 0.42, 0.22];
const CHOIR_LEVEL = 0.06;
const CHOIR_PACE_HZ = 0.08;

const SHIMMER_PACE_HZ = 0.19;
const SHIMMER_LAYER_SEMITONES = [0, 12];

const RUMBLE_LEVEL = 0.3;
const RUMBLE_TICK_MS = 50;
const RUMBLE_DEFAULT = { startSec: 0.2, endSec: 2.0, periodSec: 8 };

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function semitoneRatio(semitones) {
  return 2 ** (semitones / 12);
}

function dbToGain(db) {
  return 10 ** (db / 20);
}

function finiteOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Build the whole audio graph against the current Tone context. Only called after Tone.start(). */
function buildGraph(Tone, decaySec) {
  const temps = []; // small helper gains that should be disposed with the graph
  const keep = (node) => {
    temps.push(node);
    return node;
  };

  const limiter = new Tone.Limiter(-1).toDestination();
  const masterGain = new Tone.Gain(0);
  masterGain.connect(limiter);
  // Output tap for diagnostics only (`getLevel()`): RMS of the last 256 samples after the limiter.
  const analyser = new Tone.Analyser({ type: 'waveform', size: 256 });
  limiter.connect(analyser);

  const reverb = new Tone.Reverb({ decay: clamp(decaySec, 0.5, 12), preDelay: REVERB_PREDELAY_SEC });
  reverb.wet.value = 0.3;
  reverb.connect(masterGain);

  const premaster = new Tone.Gain(1);
  premaster.connect(reverb);

  // 1. Detuned oscillator drone through a slow lowpass (AutoFilter moves the cutoff slowly).
  //    Tone's AutoFilter owns its inner LFO, so the cutoff stays a Tone-managed node rather than a
  //    Param we would have to leave alone after connecting a signal to it.
  const droneFilter = new Tone.AutoFilter({
    frequency: DRONE_PACE_HZ,
    baseFrequency: 420,
    octaves: DRONE_SWEEP_OCTAVES,
    depth: 0.8,
    filter: { type: 'lowpass', rolloff: -24, Q: 0.8 },
  }).start();
  droneFilter.connect(premaster);
  const droneOscs = DETUNE_CENTS.map((cents, i) => {
    const osc = new Tone.Oscillator({ type: i === 1 ? 'triangle' : 'sine', frequency: 110, detune: cents });
    const gain = keep(new Tone.Gain(DRONE_GAINS[i]));
    osc.connect(gain);
    gain.connect(droneFilter);
    osc.start();
    return { osc, gain };
  });

  // 2. Slow filtered pad layers, then the two breathing gains (typing pulse, slow swell).
  //    NOTE on Tone.js semantics: connecting a signal INTO a Param makes that Param a pass-through
  //    (Tone zeroes its intrinsic value and marks Signals `overridden`; ramping an overridden
  //    Param throws). So every LFO below carries the ABSOLUTE gain range, and nothing ever writes
  //    to the modulated .gain afterwards.
  const padFilter = new Tone.Filter({ type: 'lowpass', frequency: 1100, rolloff: -12, Q: 0.5 });
  const padPulse = new Tone.Gain(1);
  const padBreath = new Tone.Gain(1);
  padFilter.connect(padPulse);
  padPulse.connect(padBreath);
  padBreath.connect(premaster);

  const padLayers = [];
  for (let layer = 0; layer < PAD_LAYER_ROOTS.length; layer++) {
    const layerGain = new Tone.Gain(0);
    layerGain.connect(padFilter);
    const oscs = PAD_VOICE_FRACTIONS.map((_, voice) => {
      const osc = new Tone.Oscillator({ type: PAD_LAYER_TYPES[layer], frequency: 110 });
      osc.detune.value = (voice - 1) * 6 + layer * 2; // slight spread between the three voices
      const gain = keep(new Tone.Gain(PAD_VOICE_GAINS[voice]));
      osc.connect(gain);
      gain.connect(layerGain);
      osc.start();
      return osc;
    });
    padLayers.push({ gain: layerGain, oscs });
  }

  // ±1.2 dB pad swell at the typing pulse rate (`pulseBpm`).
  const pulseDepth = dbToGain(PULSE_SWELL_DB) - 1;
  const pulseLfo = new Tone.LFO({ frequency: 15 / 60, min: 1 - pulseDepth, max: 1 + pulseDepth }).start();
  pulseLfo.connect(padPulse.gain);
  const breathLfo = new Tone.LFO({
    frequency: BREATH_PACE_HZ,
    min: 1 - BREATH_SWELL_RATIO,
    max: 1 + BREATH_SWELL_RATIO,
  }).start();
  breathLfo.connect(padBreath.gain);

  // 3. Choir-like formant texture: pink noise through three parallel bandpass formants.
  const choirSum = new Tone.Gain(1);
  const choirGain = new Tone.Gain(CHOIR_LEVEL);
  const choirTrem = new Tone.Gain(1);
  choirSum.connect(choirGain);
  choirGain.connect(choirTrem);
  choirTrem.connect(premaster);
  const choirNoise = new Tone.Noise({ type: 'pink' }).start();
  const choirFormants = FORMANT_FREQS.map((frequency, i) => {
    const filter = new Tone.Filter({ type: 'bandpass', frequency, Q: FORMANT_Q[i] });
    const gain = keep(new Tone.Gain(FORMANT_GAINS[i]));
    choirNoise.connect(filter);
    filter.connect(gain);
    gain.connect(choirSum);
    return filter;
  });
  const choirLfo = new Tone.LFO({ frequency: CHOIR_PACE_HZ, min: 1 - 0.25, max: 1 + 0.25 }).start();
  choirLfo.connect(choirTrem.gain);

  // 4. Rare-trait accents. Each is always in the graph; its enable gain ramps when the flag is on.
  const shimmerTrem = new Tone.Gain(1);
  const shimmerEnable = new Tone.Gain(0);
  shimmerTrem.connect(shimmerEnable);
  shimmerEnable.connect(premaster);
  const shimmerOscs = SHIMMER_LAYER_SEMITONES.map((extra, i) => {
    const osc = new Tone.Oscillator({ type: 'sine', frequency: 110 * semitoneRatio(19 + extra) });
    const gain = keep(new Tone.Gain(i === 0 ? 1 : 0.5));
    osc.connect(gain);
    gain.connect(shimmerTrem);
    osc.start();
    return osc;
  });
  const shimmerLfo = new Tone.LFO({ frequency: SHIMMER_PACE_HZ, min: 1 - 0.35, max: 1 + 0.35 }).start();
  shimmerLfo.connect(shimmerTrem.gain);

  const fifthGain = new Tone.Gain(0);
  fifthGain.connect(premaster);
  const fifthOscs = [-7, -14].map((below, i) => {
    const osc = new Tone.Oscillator({ type: 'sine', frequency: 110 * semitoneRatio(below) });
    const gain = keep(new Tone.Gain(i === 0 ? 1 : 0.6));
    osc.connect(gain);
    gain.connect(fifthGain);
    osc.start();
    return osc;
  });

  const rumbleGain = new Tone.Gain(0);
  rumbleGain.connect(premaster);
  const rumbleFilter = new Tone.Filter({ type: 'lowpass', frequency: 120, rolloff: -24, Q: 0.7 });
  rumbleFilter.connect(rumbleGain);
  const rumbleNoise = new Tone.Noise({ type: 'brown' }).start();
  rumbleNoise.connect(rumbleFilter);

  return {
    limiter,
    analyser,
    masterGain,
    reverb,
    reverbDecay: clamp(decaySec, 0.5, 12),
    premaster,
    droneFilter,
    droneOscs,
    padFilter,
    padPulse,
    padBreath,
    padLayers,
    pulseLfo,
    breathLfo,
    choirSum,
    choirGain,
    choirTrem,
    choirNoise,
    choirFormants,
    choirLfo,
    shimmerTrem,
    shimmerEnable,
    shimmerOscs,
    shimmerLfo,
    fifthGain,
    fifthOscs,
    rumbleGain,
    rumbleFilter,
    rumbleNoise,
    temps,
    startedAtSec: performance.now() / 1000,
  };
}

function disposeGraph(graph) {
  if (!graph) return;
  const dispose = (node) => {
    try {
      if (node && typeof node.dispose === 'function') node.dispose();
    } catch {
      // A node already torn down by Tone is fine.
    }
  };
  graph.droneOscs.forEach((entry) => dispose(entry.osc));
  graph.padLayers.forEach((layer) => layer.oscs.forEach(dispose));
  graph.shimmerOscs.forEach(dispose);
  graph.fifthOscs.forEach(dispose);
  graph.temps.forEach(dispose);
  graph.choirFormants.forEach(dispose);
  [
    graph.droneFilter,
    graph.padFilter,
    graph.padPulse,
    graph.padBreath,
    graph.pulseLfo,
    graph.breathLfo,
    graph.choirNoise,
    graph.choirSum,
    graph.choirGain,
    graph.choirTrem,
    graph.choirLfo,
    graph.shimmerLfo,
    graph.shimmerTrem,
    graph.shimmerEnable,
    graph.fifthGain,
    graph.rumbleNoise,
    graph.rumbleFilter,
    graph.rumbleGain,
    graph.premaster,
    graph.reverb,
    graph.masterGain,
    graph.limiter,
    graph.analyser,
  ].forEach(dispose);
}

/**
 * Create the score controller. Nothing touches the Web Audio API until `startFromGesture()` runs
 * inside a trusted event (or the gesture listeners installed by `attachGestureUnlock()` fire).
 *
 * @returns {{
 *   attachGestureUnlock: () => void,
 *   startFromGesture: () => void,
 *   notifyToneReady: () => void,
 *   holdSilent: (hold: boolean) => void,
 *   updateRecipe: (recipe: object | null) => void,
 *   setMuted: (muted: boolean) => void,
 *   isMuted: () => boolean,
 *   getState: () => string,
 *   dispose: () => void,
 * }}
 */
export function createCathedralAudio() {
  let Tone = null;
  let graph = null;
  let recipe = null;
  /** 'idle' | 'starting' | 'running' | 'failed' | 'disposed' */
  let state = 'idle';
  let muted = false;
  let listenersBound = false;
  let startPromise = null;
  let decayTimer = null;
  let rumbleTimer = null;
  let lastError = null;
  /** A trusted gesture asked for sound while Tone was still loading; the bundle retries once. */
  let pendingIntent = false;
  /** Replay gate: output stays at zero until the snapshot match allows it. */
  let outputHeld = false;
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

  /** Attempt to start the score. Must be called from inside a trusted gesture event. */
  function startFromGesture() {
    if (muted) return;
    if (state === 'running' || state === 'starting' || state === 'disposed') return;
    const T = getTone();
    if (!T) {
      // Tone has not finished loading: remember the trusted activation, do not drop it.
      pendingIntent = true;
      state = 'waiting';
      return;
    }
    pendingIntent = false;
    runStart(T);
  }

  /** The Tone bundle is in: retry a gesture recorded while it loaded (sticky activation). */
  function notifyToneReady() {
    if (muted || state === 'running' || state === 'starting' || state === 'disposed') return;
    if (!pendingIntent) return;
    const T = getTone();
    if (!T) return;
    pendingIntent = false;
    runStart(T);
  }

  function runStart(T) {
    state = 'starting';
    startPromise = (async () => {
      let built = null;
      try {
        await T.start(); // first await: resume() runs inside the gesture event when there is one
        if (state === 'disposed') return;
        built = buildGraph(T, recipe && recipe.audio ? finiteOr(recipe.audio.reverbDecaySec, DEFAULT_DECAY_SEC) : DEFAULT_DECAY_SEC);
        await built.reverb.ready;
        if (state === 'disposed') {
          disposeGraph(built);
          return;
        }
        graph = built;
        state = 'running';
        pendingIntent = false;
        applyRecipe(recipe, true);
        graph.masterGain.gain.value = 0;
        graph.masterGain.gain.rampTo(muted || outputHeld ? 0 : MASTER_LEVEL, MUTE_RAMP_SEC);
        unbindGesture();
      } catch (error) {
        if (built) disposeGraph(built);
        graph = null;
        startPromise = null;
        pendingIntent = false;
        lastError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        state = state === 'disposed' ? 'disposed' : 'failed';
        // Keep the gesture listeners bound: the next trusted activation retries.
      }
    })();
  }

  // ---------- reverb tail (debounced) ----------

  function scheduleReverbDecay(target, g) {
    const decay = clamp(target, 0.5, 12);
    if (Math.abs(decay - g.reverbDecay) < REVERB_DECAY_EPSILON_SEC) return;
    if (decayTimer) clearTimeout(decayTimer);
    decayTimer = setTimeout(async () => {
      decayTimer = null;
      if (state !== 'running' || graph !== g) return;
      try {
        g.reverb.decay = decay;
        await g.reverb.ready;
        g.reverbDecay = decay;
      } catch {
        // A failed re-render keeps the previous tail.
      }
    }, REVERB_DECAY_DEBOUNCE_MS);
  }

  // ---------- thunderstorm rumble (one sine-squared swell per 8 s cycle) ----------

  function tickRumble() {
    if (!graph || state !== 'running' || !rumble.enabled) return;
    const spec = rumble.spec || RUMBLE_DEFAULT;
    const period = Math.max(1, finiteOr(spec.periodSec, RUMBLE_DEFAULT.periodSec));
    const start = finiteOr(spec.startSec, RUMBLE_DEFAULT.startSec);
    const end = finiteOr(spec.endSec, RUMBLE_DEFAULT.endSec);
    const offset = finiteOr(spec.phaseOffsetSec, 0);
    const elapsed = performance.now() / 1000 - graph.startedAtSec;
    const q = (((elapsed + offset) % period) + period) % period;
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

  // ---------- recipe -> graph ----------

  function applyRecipe(nextRecipe, immediate) {
    const g = graph;
    if (!g || state !== 'running' || !nextRecipe || !nextRecipe.audio) return;
    const a = nextRecipe.audio;
    const glide = immediate ? 0.06 : RAMP_SEC;

    const night = clamp(finiteOr(a.night, 0), 0, 1);
    const pitch = finiteOr(a.baseFreq, 110) * finiteOr(a.nightPitchMultiplier, 1);
    const tempo = Math.max(0.5, finiteOr(a.tempoMultiplier, 1));
    const pulseBpm = clamp(finiteOr(a.pulseBpm, 15), 4, 40);

    // Drone: night lowers the pitch toward 2/3 and darkens the slow lowpass.
    g.droneOscs.forEach(({ osc }, i) => {
      osc.frequency.rampTo(i === 2 ? pitch / 2 : pitch, glide * 2);
    });
    // AutoFilter: baseFrequency/octaves are plain setters on its internal LFO range (the cutoff
    // can only jump when the night factor moves); the sweep rate is a Signal and glides.
    const droneBase = lerp(DRONE_BASE_DAY_HZ, DRONE_BASE_NIGHT_HZ, night);
    if (Math.abs(droneBase - (g.droneBaseHz ?? -1)) > 1) {
      g.droneBaseHz = droneBase;
      g.droneFilter.baseFrequency = droneBase;
      g.droneFilter.octaves = DRONE_SWEEP_OCTAVES;
    }
    g.droneFilter.frequency.rampTo(DRONE_PACE_HZ / tempo, 0.4);

    // Pads: layer count and chord width come from the message scale.
    const width = clamp(finiteOr(a.chordWidth, 7), 0, 24);
    const layerCount = clamp(Math.round(finiteOr(a.padLayers, 1)), 1, PAD_LAYER_ROOTS.length);
    g.padLayers.forEach((layer, li) => {
      layer.oscs.forEach((osc, vi) => {
        const semitones = PAD_LAYER_ROOTS[li] + width * PAD_VOICE_FRACTIONS[vi];
        osc.frequency.rampTo(pitch * semitoneRatio(semitones), glide * 2);
      });
      const active = li < layerCount;
      layer.gain.gain.rampTo(active ? PAD_LAYER_GAINS[li] : 0, active ? 0.5 : 0.3);
    });
    g.padFilter.frequency.rampTo(lerp(1500, 620, night), glide);

    // Typing rhythm: the pulse LFO carries no day/night multiplier; the swell pace does.
    g.pulseLfo.frequency.rampTo(pulseBpm / 60, 0.25);
    g.breathLfo.frequency.rampTo(BREATH_PACE_HZ / tempo, 0.4);
    g.choirLfo.frequency.rampTo(CHOIR_PACE_HZ / tempo, 0.4);
    g.choirFormants.forEach((filter, i) => {
      filter.frequency.rampTo(FORMANT_FREQS[i] * lerp(1, 0.82, night), 0.4);
    });

    // Reverb: wet slews now, tail length re-renders after typing settles.
    g.reverb.wet.rampTo(clamp(finiteOr(a.reverbWet, 0.3), 0, 1), RAMP_SEC);
    scheduleReverbDecay(finiteOr(a.reverbDecaySec, DEFAULT_DECAY_SEC), g);

    // Rare accents.
    const rare = a.rareEffects || {};

    const moon = rare.full_moon || null;
    const moonShimmer = (moon && moon.shimmer) || {};
    const moonSemitones = finiteOr(moonShimmer.semitonesAbove, 19);
    const moonDb = finiteOr(moonShimmer.gainDb, -18);
    g.shimmerOscs.forEach((osc, i) => osc.frequency.rampTo(pitch * semitoneRatio(moonSemitones + i * 12), glide * 2));
    g.shimmerEnable.gain.rampTo(moon && moon.enabled ? dbToGain(moonDb) : 0, 0.6);

    const midnight = rare.local_midnight || null;
    const deepFifth = (midnight && midnight.deepFifth) || {};
    const fifthBelow = finiteOr(deepFifth.semitonesBelow, 7);
    const fifthDb = finiteOr(deepFifth.gainDb, -14);
    g.fifthOscs.forEach((osc, i) => osc.frequency.rampTo(pitch * semitoneRatio(i === 0 ? -fifthBelow : -fifthBelow * 2), glide * 2));
    g.fifthGain.gain.rampTo(midnight && midnight.enabled ? dbToGain(fifthDb) : 0, 0.6);

    const storm = rare.thunderstorm || null;
    setRumble(!!(storm && storm.enabled), storm && storm.rumble ? storm.rumble : RUMBLE_DEFAULT);
  }

  return {
    /** Bind passive one-time gesture listeners (pointerdown + keydown) that unlock the audio. */
    attachGestureUnlock() {
      bindGesture();
    },

    /** Start from inside a trusted event (e.g. the unmute click). Honours the mute state. */
    startFromGesture,

    /** The Tone bundle is in: retry a gesture that was recorded while it was still loading. */
    notifyToneReady,

    /** Hold the output at zero without touching the context (replay gate). */
    holdSilent(hold) {
      outputHeld = !!hold;
      if (graph && state === 'running') {
        graph.masterGain.gain.rampTo(muted || outputHeld ? 0 : MASTER_LEVEL, MUTE_RAMP_SEC);
      }
    },

    /** Feed the latest recipe; every parameter slews, nothing restarts. */
    updateRecipe(nextRecipe) {
      recipe = nextRecipe || null;
      if (state === 'running' && graph) applyRecipe(recipe, false);
      else if (pendingIntent) notifyToneReady();
    },

    /** Ramp out/in over 160 ms. Audio keeps running while muted so unmute is instant. */
    setMuted(nextMuted) {
      muted = !!nextMuted;
      if (graph && state === 'running') {
        graph.masterGain.gain.rampTo(muted || outputHeld ? 0 : MASTER_LEVEL, MUTE_RAMP_SEC);
      }
    },

    isMuted() {
      return muted;
    },

    getState() {
      return state;
    },

    /** The last start failure, for diagnostics only (state is what callers act on). */
    getLastError() {
      return lastError;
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
      pendingIntent = false;
      unbindGesture();
      if (decayTimer) {
        clearTimeout(decayTimer);
        decayTimer = null;
      }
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
    },
  };
}
