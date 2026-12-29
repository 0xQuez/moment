'use client';

// Moment — ReplayPlayer: the stored snapshot first, live replay only on request (design-spec §6).
//
// A posted moment is FROZEN: its record (`raw_inputs`, `generator_version`, `palette_hash`,
// `snapshot_url`) is the only input. Nothing here ever asks for live weather, geo headers or the
// clock — the recipe comes from `getGenerator(version).buildRecipe(moment.raw_inputs)`.
//
// The flow on a tap:
//   1. the stored image stays on screen (`Preparing replay…` state, no blank frame),
//   2. the generator version, seed and palette hash must match the record,
//   3. the frame rendered offscreen at the stored `snapshot_t` must match the stored snapshot
//      (mean absolute pixel difference under 2%, `src/lib/snapshot-gate.ts`),
//   4. only then does the live canvas mount, advancing from `snapshot_t`, with the Tone.js score
//      started from inside the tap (the tap is the autoplay gesture),
//   5. any failure — a thrown error, a rejected version, a failed gate, a render error caught by
//      the boundary — unmounts the canvas, keeps the snapshot visible, shows a discreet notice
//      and reports `{ moment_id, generator_version, browser, error_text }` to `POST /api/errors`.
//
// Two QA hooks read from the query string (both documented in the README):
//   ?verifySnapshot=1   — paint the stored frame at `snapshot_t` immediately, no audio, and expose
//                         `window.__MOMENT_REPLAY_READY__ = { id, seed, paletteHash, snapshot_t }`
//                         so Playwright / the nightly job can diff the canvas against the saved
//                         image.
//   ?forceReplayError=1 — run the failure path on load, so the fallback + error report are
//                         covered by the E2E suite without breaking anything for real.

import {
  Component,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';

import { publishAudioDiagnostics } from '@/audio/diagnostics.js';
import { createCathedralAudio } from '@/audio/cathedral.js';
import { createVinylBarAudio } from '@/audio/vinyl-bar.js';
import { MomentCanvas, type MomentCanvasHandle } from '@/components/MomentCanvas';
import { getGenerator, hasGenerator } from '@/engine/registry.js';
import {
  SNAPSHOT_HEIGHT,
  SNAPSHOT_WIDTH,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  renderFrameToCanvas,
} from '@/lib/snapshot';
import { compareWithStoredSnapshot } from '@/lib/snapshot-gate';
import { isTrustedInput } from '@/lib/trusted-input';
import type { PublicMoment, Recipe } from '@/lib/types';
import { loadVendor } from '@/lib/vendor-client';

/** design-spec §6, exact banner copy. */
export const REPLAY_UNAVAILABLE_COPY = 'Live replay unavailable. Showing the saved snapshot.';
export const BOTH_IMAGES_UNAVAILABLE_COPY = 'Live replay and the saved image are unavailable.';
export const SOUND_BLOCKED_COPY = 'Sound couldn’t start. Replay is silent.';

/** How long after a start attempt we accept a failed audio state as a real failure. */
const SOUND_CHECK_MS = 1200;

type ScoreController = ReturnType<typeof createVinylBarAudio> | ReturnType<typeof createCathedralAudio>;

/** The optional shared-timeline hook: the score reads the canvas's painted `t` for the swell. */
interface ScoreOptions {
  getTimelineSeconds?: () => number;
}

/**
 * A moment keeps the score it was posted with: v1.0.0 played the cathedral pad, v1.1.0 plays the
 * vinyl-bar record. The dispatch is explicit per generator version — an unknown version is an
 * error, never a silent fallback to another controller.
 */
const SCORE_CONTROLLERS: Record<string, (options?: ScoreOptions) => ScoreController> = {
  'v1.0.0': () => createCathedralAudio(),
  'v1.1.0': (options) => createVinylBarAudio(options),
};

function createScoreFor(version: string, options?: ScoreOptions): ScoreController {
  const make = SCORE_CONTROLLERS[version];
  if (!make) throw new Error(`no score controller for generator version: ${String(version)}`);
  return make(options);
}

/** Imperative hook for the detail page: its `Play live replay` button lives outside this component. */
export interface ReplayPlayerHandle {
  /** Call synchronously from the trusted tap before flipping `playing` to true. */
  primeFromTap: () => void;
}

type Phase = 'snapshot' | 'preparing' | 'live' | 'verify';

interface ReplayErrorBoundaryProps {
  children: ReactNode;
  onError: (message: string) => void;
}

/** Catches a render error inside the live canvas: the snapshot underneath simply stays put. */
class ReplayErrorBoundary extends Component<ReplayErrorBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    this.props.onError(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export interface ReplayPlayerProps {
  moment: PublicMoment;
  /**
   * `card` — the board thumbnail is the playback toggle (captioned `Play` / `Stop replay`).
   * `detail` — the page owns the `Play live replay` button; this renders the frame + notices.
   */
  variant?: 'card' | 'detail';
  /** Parent-owned: true while this player is the one playing (one live graph at a time). */
  playing: boolean;
  /** The global mute preference (`AudioToggle`); replay respects it. */
  muted: boolean;
  /** Toggle request from the art (card variant) — the parent flips `playing`. */
  onTogglePlay: () => void;
  /** The player stopped on its own (failure) — the parent clears `playing`. */
  onStop?: () => void;
}

export const ReplayPlayer = forwardRef<ReplayPlayerHandle, ReplayPlayerProps>(function ReplayPlayer(
  { moment, variant = 'detail', playing, muted, onTogglePlay, onStop },
  ref,
) {
  const [phase, setPhase] = useState<Phase>('snapshot');
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [flags, setFlags] = useState({ verify: false, forceError: false });
  const [imgSrc, setImgSrc] = useState(variant === 'card' ? moment.thumbnail_url : moment.snapshot_url);
  const [imageBroken, setImageBroken] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const runRef = useRef(0);
  const audioRef = useRef<ScoreController | null>(null);
  const canvasRef = useRef<MomentCanvasHandle | null>(null);
  const soundTimerRef = useRef<number | null>(null);
  const errorReportedRef = useRef(false);
  /** Releases this player's own diagnostics handle; never another player's (identity-checked). */
  const releaseDiagnosticsRef = useRef<(() => void) | null>(null);
  const onStopRef = useRef(onStop);
  const mutedRef = useRef(muted);
  const forceErrorRef = useRef(false);
  const momentRef = useRef(moment);
  onStopRef.current = onStop;
  mutedRef.current = muted;
  momentRef.current = moment;

  /** The score's storm swell reads the same `t` the canvas paints (replay starts at snapshot_t). */
  const timelineForCanvas = useCallback(() => {
    const painted = canvasRef.current?.getTimeSeconds();
    if (typeof painted === 'number' && Number.isFinite(painted)) return painted;
    return momentRef.current.raw_inputs.snapshot_t ?? 0;
  }, []);

  /**
   * Publish the read-only diagnostics handle for this score (observational getters only — never
   * the controller, so the replay gate, the mute and the graph stay the app's own). Replaces this
   * player's previous handle; the earlier release becomes a no-op.
   */
  const publishDiagnostics = useCallback((audio: ScoreController) => {
    releaseDiagnosticsRef.current?.();
    releaseDiagnosticsRef.current = publishAudioDiagnostics(audio);
  }, []);

  /**
   * Runs synchronously inside the tap's trusted event (autoplay policy): create the score, start
   * its context, and hold its output silent. The snapshot gate still decides whether a single
   * sample is ever heard — `startReplay` releases the hold only after the gate passes, and
   * `failReplay` disposes the graph if it does not.
   */
  const primeScoreFromTap = useCallback(() => {
    if (audioRef.current) return;
    const current = momentRef.current;
    if (forceErrorRef.current) return;
    if (!hasGenerator(current.generator_version)) return;
    try {
      const built = getGenerator(current.generator_version).buildRecipe(current.raw_inputs) as Recipe;
      const audio = createScoreFor(current.generator_version, { getTimelineSeconds: timelineForCanvas });
      audioRef.current = audio;
      audio.updateRecipe(built);
      audio.setMuted(mutedRef.current);
      audio.holdSilent(true);
      audio.startFromGesture(); // this tap is the trusted gesture: the context resumes now
      publishDiagnostics(audio);
    } catch {
      // A missing generator/controller is handled by startReplay's own validation + error report.
      const failed = audioRef.current;
      audioRef.current = null;
      releaseDiagnosticsRef.current?.();
      releaseDiagnosticsRef.current = null;
      if (failed) {
        try {
          failed.dispose();
        } catch {
          // Already torn down.
        }
      }
    }
  }, [publishDiagnostics, timelineForCanvas]);

  useImperativeHandle(ref, () => ({ primeFromTap: primeScoreFromTap }), [primeScoreFromTap]);

  /**
   * The play/stop control of the art. Only a real click is a gesture: a script-dispatched click
   * is dropped before anything happens — no primed score, no phase change, no audio
   * (src/lib/trusted-input.ts). A keyboard Enter/Space on the button is a trusted click too.
   */
  const toggleFromClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (!isTrustedInput(event)) return;
      // Prime inside this trusted click, before the parent flips `playing`.
      if (!playing) primeScoreFromTap();
      onTogglePlay();
    },
    [onTogglePlay, playing, primeScoreFromTap],
  );

  // QA hooks: read once after mount (the SSR pass has no `window`).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verify = params.get('verifySnapshot') === '1';
    const forceError = params.get('forceReplayError') === '1';
    forceErrorRef.current = forceError;
    if (verify || forceError) setFlags({ verify, forceError });
  }, []);

  const stopAudio = useCallback(() => {
    if (soundTimerRef.current !== null) {
      window.clearTimeout(soundTimerRef.current);
      soundTimerRef.current = null;
    }
    const audio = audioRef.current;
    audioRef.current = null;
    // Drop this player's own handle first (identity-checked: a newer player's handle survives),
    // then tear the score down.
    const releaseDiagnostics = releaseDiagnosticsRef.current;
    releaseDiagnosticsRef.current = null;
    releaseDiagnostics?.();
    if (!audio) return;
    try {
      audio.dispose();
    } catch {
      // A controller already torn down is fine.
    }
  }, []);

  const reportReplayError = useCallback((errorText: string) => {
    if (errorReportedRef.current) return;
    errorReportedRef.current = true;
    const current = momentRef.current;
    const payload = {
      moment_id: current.id,
      generator_version: current.generator_version,
      browser: typeof navigator === 'undefined' ? 'unknown' : navigator.userAgent,
      error_text: errorText,
    };
    // Best effort: the snapshot is already kept, so a failed report changes nothing for the reader.
    fetch('/api/errors', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }, []);

  const failReplay = useCallback(
    (error: unknown) => {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      runRef.current += 1; // cancel anything still in flight
      stopAudio();
      setPhase('snapshot');
      setRecipe(null);
      setFailure(message);
      setSoundBlocked(false);
      setAnnouncement(REPLAY_UNAVAILABLE_COPY);
      reportReplayError(message);
      onStopRef.current?.();
    },
    [reportReplayError, stopAudio],
  );

  /** The stored-frame gate + live start. Called from the effect that follows the `playing` prop. */
  const startReplay = useCallback(async () => {
    const token = (runRef.current += 1);
    const current = momentRef.current;
    errorReportedRef.current = false;
    setFailure(null);
    setSoundBlocked(false);
    setPhase('preparing');
    setAnnouncement('Preparing replay…');

    try {
      // A QA hook that proves the fallback path end to end (?forceReplayError=1).
      if (forceErrorRef.current) throw new Error('replay failed (forceReplayError=1 QA hook)');

      if (!hasGenerator(current.generator_version)) {
        throw new Error(`unsupported generator version: ${current.generator_version}`);
      }
      const generator = getGenerator(current.generator_version);
      const built = generator.buildRecipe(current.raw_inputs) as Recipe;

      // The identity the record was frozen with must be the identity this build produces.
      if (built.seed !== current.seed) throw new Error('replay identity mismatch: seed');
      if (built.paletteHash !== current.palette_hash) throw new Error('replay identity mismatch: palette hash');

      // Compatibility gate: the frame at the stored snapshot_t must match the stored snapshot.
      const snapshot_t = current.raw_inputs.snapshot_t;
      const rendered = renderFrameToCanvas(generator, built, snapshot_t, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT);
      const gate = await compareWithStoredSnapshot(rendered, current.snapshot_url);
      if (runRef.current !== token) return;
      if (!gate.ok) throw new Error(`snapshot gate failed: ${gate.reason ?? 'frames differ'}`);

      setRecipe(built);
      setPhase('live');
      setAnnouncement(`Live replay of ${current.stamp}.`);

      // The score bundle is warmed on mount (`VendorScripts`). A gesture recorded while it was
      // still loading is retried here once the bundle arrives; a missing bundle is an audio-only
      // problem: the art still plays, silent, and the banner offers `Try sound again`.
      try {
        await loadVendor('Tone');
      } catch {
        // Fall through: the controller reports `failed` / `waiting` and the sound notice shows.
      }
      if (runRef.current !== token) return;

      let audio = audioRef.current;
      if (!audio) {
        // No tap prime (the retry button starts the player without one): create the score now and
        // attempt the unlock. `playing` only ever flips from a click that passed the trusted-input
        // check above, so this deferred resume rides that trusted activation.
        audio = createScoreFor(current.generator_version, { getTimelineSeconds: timelineForCanvas });
        audioRef.current = audio;
        audio.updateRecipe(built);
        audio.setMuted(mutedRef.current);
        audio.holdSilent(true);
        audio.startFromGesture();
        publishDiagnostics(audio);
      } else {
        // Primed at the tap: the context is already unlocked, output was held silent, and the
        // recipe is the verified one.
        audio.updateRecipe(built);
        audio.setMuted(mutedRef.current);
      }
      // The snapshot gate has passed: retry a slow-bundle gesture, then let the score be heard.
      audio.notifyToneReady();
      audio.holdSilent(false);

      soundTimerRef.current = window.setTimeout(() => {
        soundTimerRef.current = null;
        if (runRef.current !== token) return;
        const audioState = audioRef.current?.getState();
        if ((audioState === 'failed' || audioState === 'waiting') && !mutedRef.current) setSoundBlocked(true);
      }, SOUND_CHECK_MS);
    } catch (error) {
      if (runRef.current !== token) return;
      failReplay(error);
    }
  }, [failReplay, publishDiagnostics, timelineForCanvas]);

  // Start / stop follow the parent's `playing` prop (at most one live player on the board).
  useEffect(() => {
    if (playing) {
      void startReplay();
      return;
    }
    runRef.current += 1;
    stopAudio();
    setPhase('snapshot');
    setRecipe(null);
    setSoundBlocked(false);
  }, [playing, startReplay, stopAudio]);

  // ?verifySnapshot=1: paint the stored frame immediately, no audio, and publish the identity.
  useEffect(() => {
    if (!flags.verify) return;
    try {
      if (!hasGenerator(moment.generator_version)) {
        throw new Error(`unsupported generator version: ${moment.generator_version}`);
      }
      const generator = getGenerator(moment.generator_version);
      const built = generator.buildRecipe(moment.raw_inputs) as Recipe;
      if (built.seed !== moment.seed || built.paletteHash !== moment.palette_hash) {
        throw new Error('replay identity mismatch');
      }
      setRecipe(built);
      setPhase('verify');
    } catch (error) {
      failReplay(error);
    }
  }, [flags.verify, moment, failReplay]);

  // ?forceReplayError=1: exercise the failure path on load.
  useEffect(() => {
    if (!flags.forceError) return;
    failReplay(new Error('replay failed (forceReplayError=1 QA hook)'));
  }, [flags.forceError, failReplay]);

  // Mute changes apply to the running score; an explicit unmute retries activation in this task.
  // `muted` only goes true -> false through `useMutedPreference`'s toggle, which drops untrusted
  // clicks (src/lib/trusted-input.ts), so this deferred resume rides a real gesture.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.setMuted(muted);
    if (!muted) {
      setSoundBlocked(false);
      if (audio.getState() === 'idle') audio.startFromGesture();
    }
  }, [muted]);

  useEffect(
    () => () => {
      runRef.current += 1;
      stopAudio();
    },
    [stopAudio],
  );

  const handleFirstFrame = useCallback(() => {
    const ready = {
      id: moment.id,
      seed: moment.seed,
      paletteHash: moment.palette_hash,
      snapshot_t: moment.raw_inputs.snapshot_t,
      mode: phase === 'verify' ? 'verify' : 'live',
    };
    (window as unknown as Record<string, unknown>).__MOMENT_REPLAY_READY__ = ready;
  }, [moment, phase]);

  const handleCanvasError = useCallback(
    (message: string) => {
      failReplay(new Error(message));
    },
    [failReplay],
  );

  const handleBoundaryError = useCallback(
    (message: string) => {
      failReplay(new Error(message));
    },
    [failReplay],
  );

  const handleImageError = useCallback(() => {
    // A failed thumbnail falls back to the full snapshot once, then gives up honestly.
    if (imgSrc !== moment.snapshot_url) {
      setImgSrc(moment.snapshot_url);
      return;
    }
    setImageBroken(true);
  }, [imgSrc, moment.snapshot_url]);

  const retrySound = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    // Only a real click may retry the unlock: a script-dispatched click is not a gesture.
    if (!isTrustedInput(event)) return;
    const audio = audioRef.current;
    if (!audio) {
      if (playing) void startReplay();
      return;
    }
    setSoundBlocked(false);
    audio.setMuted(mutedRef.current);
    audio.startFromGesture();
    soundTimerRef.current = window.setTimeout(() => {
      soundTimerRef.current = null;
      const state = audioRef.current?.getState();
      if (state === 'failed' || state === 'waiting') setSoundBlocked(true);
    }, SOUND_CHECK_MS);
  }, [playing, startReplay]);

  const showCanvas = recipe !== null && (phase === 'live' || phase === 'verify');
  const snapshotAlt = `Saved artwork for ${moment.stamp}`;
  const isCard = variant === 'card';
  const caption = phase === 'preparing' ? 'Preparing replay…' : playing ? 'Stop replay' : 'Play';

  const frame = (
    <div className="replay-frame" data-replay-phase={phase}>
      {imageBroken && !showCanvas ? (
        <p className="replay-image-missing">Image unavailable.</p>
      ) : (
        <img
          className="replay-image"
          src={imgSrc}
          width={isCard ? THUMBNAIL_WIDTH : SNAPSHOT_WIDTH}
          height={isCard ? THUMBNAIL_HEIGHT : SNAPSHOT_HEIGHT}
          alt={isCard ? '' : snapshotAlt}
          loading={isCard ? 'lazy' : 'eager'}
          decoding="async"
          data-replay-snapshot="1"
          onError={handleImageError}
        />
      )}
      {showCanvas ? (
        <div className="replay-canvas">
          <ReplayErrorBoundary key={`${phase}:${recipe?.seed ?? ''}`} onError={handleBoundaryError}>
            <MomentCanvas
              ref={canvasRef}
              recipe={recipe}
              paused={phase === 'verify'}
              fixedTimeSeconds={phase === 'verify' ? moment.raw_inputs.snapshot_t : null}
              startTimeSeconds={phase === 'live' ? moment.raw_inputs.snapshot_t : null}
              onFirstFrame={handleFirstFrame}
              onError={handleCanvasError}
              label={`Live replay of ${moment.stamp}`}
            />
          </ReplayErrorBoundary>
        </div>
      ) : null}
    </div>
  );

  const notices = (
    <>
      {failure ? (
        <div className="replay-notice" role="status" data-replay-notice="unavailable">
          <p className="replay-notice-text">
            {imageBroken ? BOTH_IMAGES_UNAVAILABLE_COPY : REPLAY_UNAVAILABLE_COPY}
          </p>
          <button
            type="button"
            className="text-button"
            onClick={(event) => {
              // Only a real click may retry: a script-dispatched one changes nothing.
              if (!isTrustedInput(event)) return;
              onTogglePlay();
            }}
          >
            Try replay again
          </button>
        </div>
      ) : soundBlocked ? (
        <div className="replay-notice" role="status" data-replay-notice="sound">
          <p className="replay-notice-text">{SOUND_BLOCKED_COPY}</p>
          <button type="button" className="text-button" onClick={retrySound}>
            Try sound again
          </button>
        </div>
      ) : null}
    </>
  );

  const liveRegion = (
    <p className="visually-hidden" role="status" aria-live="polite">
      {announcement}
    </p>
  );

  if (isCard) {
    return (
      <div className="replay replay--card">
        <button
          type="button"
          className="card-art"
          aria-label={playing ? `Stop replay of ${moment.stamp}` : `Play ${moment.stamp}`}
          aria-pressed={playing}
          onClick={toggleFromClick}
          data-replay-toggle="1"
        >
          {frame}
          <span className="card-caption" data-replay-caption="1">
            {caption}
          </span>
        </button>
        {notices}
        {liveRegion}
      </div>
    );
  }

  return (
    <div className="replay replay--detail">
      {frame}
      {notices}
      {liveRegion}
    </div>
  );
});

export default ReplayPlayer;
