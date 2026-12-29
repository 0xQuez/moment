'use client';

// Moment — the `/` experience (design-spec §4, §5; PLAN Q1/Q5/Q13).
//
// Frame 0 (SSR): header, the 4:5 matte frame with the vinyl record, the message textarea right
// under it, the mute toggle. Nothing here needs p5, Tone or the world fetch, and the textarea is
// uncontrolled so text typed before hydration is adopted, never replaced.
//
// Ready: the reveal runs (canvas 0 -> .45 over 280 ms, then -> 1 while the record scales to .87
// and fades over 680 ms); at 960 ms the canvas starts advancing from t=0 and the controls below
// the field fade in over 640 ms. The first trusted gesture (typing counts) unlocks the score —
// including one made before the client chunks arrive: an inline bootstrap from the HTML records
// it and unlocks a context, and `attachGestureUnlock()` adopts both (src/lib/first-gesture.js).
//
// Editing the message rebuilds the recipe on every committed change: the canvas repaints on the
// next frame and the score slews over 160 ms. Posting captures the exact frame + `snapshot_t`,
// freezes the moment, swaps to the stored snapshot + ownership stamp, and read-only explanations.

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';

import { publishAudioDiagnostics } from '@/audio/diagnostics.js';
import { createVinylBarAudio } from '@/audio/vinyl-bar.js';
import { AudioToggle } from '@/components/AudioToggle';
import { ClockSlider } from '@/components/ClockSlider';
import { ExplanationEditor } from '@/components/ExplanationEditor';
import { MomentCanvas, type MomentCanvasHandle } from '@/components/MomentCanvas';
import { OwnershipStamp } from '@/components/OwnershipStamp';
import { RareBadges } from '@/components/RareBadges';
import { VendorScripts } from '@/components/VendorScripts';
import { VinylLoader, type LoaderStatus } from '@/components/VinylLoader';
import { YourMomentsStrip } from '@/components/YourMomentsStrip';
import { buildRecipe } from '@/engine/gen-v1.1.js';
import { LATEST_GENERATOR_VERSION } from '@/engine/registry.js';
import { DEFAULT_DWELL_THRESHOLD_SEC } from '@/engine/sound-v2.js';
import { wrapHours } from '@/lib/clock';
import { detectDeviceType, type DeviceType } from '@/lib/device';
import { firstGestureBootstrapScript } from '@/lib/first-gesture';
import { readMutedPreference, writeMutedPreference } from '@/lib/prefs';
import { isTrustedInput } from '@/lib/trusted-input';
import { loadVendor } from '@/lib/vendor-client';
import {
  MESSAGE_MAX_CODE_POINTS,
  RhythmRecorder,
  neutralRhythm,
  normalizeMessageText,
  trimmedCodePointCount,
} from '@/lib/rhythm';
import type {
  ExplanationRow,
  PublicMoment,
  Recipe,
  Rhythm,
  SoundExplanation,
  WorldResponse,
  YourMoment,
} from '@/lib/types';

type LoadState = 'loading' | 'slow' | 'error' | 'ready';
type Stage = 0 | 1 | 2 | 3;

interface PostState {
  status: 'idle' | 'submitting' | 'error' | 'posted';
  error?: string;
  posted?: PublicMoment;
  snapshotDataUrl?: string;
}

interface ClockTestState {
  active: boolean;
  hour: number;
}

const REVEAL_VEIL_MS = 280;
const REVEAL_FADE_MS = 960;
const SLOW_LOAD_MS = 5000;

function roundTenth(hours: number): number {
  if (!Number.isFinite(hours)) return 0;
  return Math.min(24, Math.max(0, Math.round(hours * 10) / 10));
}

/** `?clock=` is a finite hour in 0..24; empty or invalid falls back to the captured hour. */
function parseClockParam(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 24) return null;
  return roundTenth(parsed);
}

/** 24-hour label for the clock test (`24.0` reads `24:00 local`). */
function clockLabel24(hours: number): string {
  const safe = Number.isFinite(hours) ? Math.min(24, Math.max(0, hours)) : 0;
  const totalMinutes = Math.round(safe * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function postErrorCopy(code: string | undefined, status: number): string {
  if (code === 'LINK_BLOCKED') return 'Remove links before posting.';
  if (code === 'SLUR_BLOCKED') return 'Edit your message to remove prohibited language.';
  if (code === 'RATE_LIMITED' || status === 429) return 'You’ve reached the posting limit. Try again later.';
  return 'Your moment wasn’t posted. Try again.';
}

function toYourMoment(moment: PublicMoment): YourMoment {
  return {
    id: moment.id,
    seq: moment.seq,
    stamp: moment.stamp,
    thumbnail_url: moment.thumbnail_url,
    snapshot_url: moment.snapshot_url,
    city: moment.city,
    local_time: moment.local_time,
    flags: moment.flags,
    created_at: moment.created_at,
  };
}

export default function Page() {
  const canvasRef = useRef<MomentCanvasHandle | null>(null);
  const messageRef = useRef<HTMLTextAreaElement | null>(null);
  const postButtonRef = useRef<HTMLButtonElement | null>(null);
  const postedHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const audioRef = useRef<ReturnType<typeof createVinylBarAudio> | null>(null);
  const recorderRef = useRef<RhythmRecorder | null>(null);
  const requestRef = useRef(0);
  const lastCommittedRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  const focusPostedHeadingRef = useRef(false);
  const revealStartedRef = useRef(false);
  const revealTimersRef = useRef<number[]>([]);
  /** `performance.now()` when the reveal began — the dwell clock (PLAN "time spent", v1.1.0). */
  const revealStartedAtRef = useRef<number | null>(null);
  const dwellTimerRef = useRef<number | null>(null);
  /** `performance.now()` when drums are due (reveal start + threshold), for resuming a draft. */
  const dwellDeadlineAtRef = useRef<number | null>(null);

  const [attempt, setAttempt] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [world, setWorld] = useState<WorldResponse | null>(null);
  const [yourMoments, setYourMoments] = useState<YourMoment[]>([]);
  const [message, setMessage] = useState('');
  const [rhythm, setRhythm] = useState<Rhythm | null>(null);
  const [deviceType, setDeviceType] = useState<DeviceType>('desktop');
  const [visualReady, setVisualReady] = useState(false);
  const [stage, setStage] = useState<Stage>(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [motionChoice, setMotionChoice] = useState<boolean | null>(null);
  const [muted, setMuted] = useState(false);
  const [clockTest, setClockTest] = useState<ClockTestState>({ active: false, hour: 0 });
  const [post, setPost] = useState<PostState>({ status: 'idle' });
  const [fieldTouched, setFieldTouched] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const hasWorld = world !== null;

  // ---------- score: created once, unlocked by the first trusted gesture ----------

  useEffect(() => {
    // The score listens for the first trusted gesture at once and reads the canvas's painted time
    // for the storm swell, so audio and art share one timeline. A gesture already made before this
    // effect ran (the SSR field answered it while the chunks loaded) is taken over here, with the
    // context the inline bootstrap unlocked inside that gesture.
    const audio = createVinylBarAudio({
      getTimelineSeconds: () => canvasRef.current?.getTimeSeconds() ?? 0,
    });
    audioRef.current = audio;
    audio.attachGestureUnlock();
    // A gesture recorded while the Tone bundle was still loading is retried when it arrives.
    loadVendor('Tone')
      .then(() => audio.notifyToneReady())
      .catch(() => {
        // Audio failure alone never prevents the art from being revealed or posted.
      });
    // Diagnostics handle for the headless checks: the read-only facade (observational getters
    // only — never the controller, so nothing on it can start, gate, mute or dispose the score).
    const releaseDiagnostics = publishAudioDiagnostics(audio);
    return () => {
      audioRef.current = null;
      // Identity-checked: a later player's handle is left alone (src/audio/diagnostics.js).
      releaseDiagnostics();
      audio.dispose();
    };
  }, []);

  // Device type: one of the eleven sound-lane inputs (v1.1.0). Detected after mount so the
  // server-rendered explanation row never disagrees with the first client render.
  useEffect(() => {
    setDeviceType(detectDeviceType());
  }, []);

  // Remembered mute preference: `moment_muted` ("true" / "false"), default false.
  useEffect(() => {
    const preferred = readMutedPreference();
    setMuted(preferred);
    audioRef.current?.setMuted(preferred);
  }, []);

  // Reduced motion: stop the record, skip the reveal, start the art paused at its first frame.
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // ---------- world fetch (real or server fallback), with the 5 s slow path and Retry ----------

  useEffect(() => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    let cancelled = false;
    setLoadState('loading');
    setVisualReady(false);

    const search = typeof window === 'undefined' ? '' : window.location.search;
    fetch(`/api/world${search}`, { credentials: 'same-origin', cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`world ${response.status}`);
        return (await response.json()) as WorldResponse;
      })
      .then((data) => {
        if (cancelled || requestId !== requestRef.current) return;
        setWorld(data);
        setYourMoments(Array.isArray(data.your_moments) ? data.your_moments : []);
        const params = new URLSearchParams(window.location.search);
        if (params.has('clock')) {
          const parsed = parseClockParam(params.get('clock'));
          setClockTest({
            active: true,
            hour: parsed === null ? roundTenth(data.world_inputs.time_of_day) : parsed,
          });
        }
        setLoadState('ready');
      })
      .catch(() => {
        if (!cancelled && requestId === requestRef.current) setLoadState('error');
      });

    const slowTimer = window.setTimeout(() => {
      if (!cancelled && requestId === requestRef.current) {
        setLoadState((current) => (current === 'loading' ? 'slow' : current));
      }
    }, SLOW_LOAD_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
    };
  }, [attempt]);

  // Adopt anything typed into the native textarea before hydration (no invented key timings).
  useEffect(() => {
    const element = messageRef.current;
    if (!element) return;
    lastCommittedRef.current = element.value;
    if (element.value) setMessage(element.value);
  }, []);

  // ---------- the draft recipe: world inputs + message + rhythm (+ clock test preview) ----------

  const draftInputs = useMemo(() => {
    if (!world) return null;
    const w = world.world_inputs;
    const active = clockTest.active;
    return {
      ...w,
      time_of_day: active ? wrapHours(clockTest.hour) : w.time_of_day,
      local_time_label: active ? clockLabel24(clockTest.hour) : w.local_time_label,
      message,
      rhythm: rhythm ?? neutralRhythm(),
      device_type: deviceType,
      dwell_threshold_sec: DEFAULT_DWELL_THRESHOLD_SEC,
      // The draft has not been posted yet: dwell only advances in the live page (and is stored at
      // posting time). Replaying a posted moment uses the stored value instead.
      dwell_sec: 0,
    };
  }, [world, message, rhythm, clockTest, deviceType]);

  const recipe: Recipe | null = useMemo(() => (draftInputs ? buildRecipe(draftInputs) : null), [draftInputs]);

  // Once posted, the saved record (`raw_inputs`, including its dwell_sec) is the recipe the
  // confirmation shows and the score plays; before that the live draft is. Both the score and the
  // explanation rows read `activeRecipe`, so the confirmation can never drift from the record.
  const frozenMoment = post.status === 'posted' ? post.posted : undefined;
  const frozenRecipe: Recipe | null = useMemo(
    () => (frozenMoment ? buildRecipe(frozenMoment.raw_inputs) : null),
    [frozenMoment],
  );
  const activeRecipe: Recipe | null = frozenRecipe ?? recipe;

  // Keep the score's parameters in step with the active recipe (typing, rhythm, clock test, and
  // the frozen record's stored dwell gate after posting).
  useEffect(() => {
    audioRef.current?.updateRecipe(activeRecipe);
  }, [activeRecipe]);

  // ---------- the live dwell clock (drums only; v1.1.0) ----------

  const clearDwellTimer = useCallback(() => {
    if (dwellTimerRef.current !== null) {
      window.clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
  }, []);

  /** Open the drum gate once, `delayMs` from now. The lane, chords and seed never move. */
  const armDwellTimer = useCallback(
    (delayMs: number) => {
      clearDwellTimer();
      dwellTimerRef.current = window.setTimeout(() => {
        dwellTimerRef.current = null;
        audioRef.current?.setDrumsOn(true);
        setAnnouncement('Drums are in.');
      }, Math.max(0, delayMs));
    },
    [clearDwellTimer],
  );

  /**
   * A failed save put the draft back on its live clock: the timer stopped at the Post click, so
   * resume it for whatever is left of the threshold (opening the gate now if it already passed).
   */
  const resumeDwellClock = useCallback(() => {
    const deadline = dwellDeadlineAtRef.current;
    if (deadline === null) return;
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      clearDwellTimer();
      audioRef.current?.setDrumsOn(true);
      setAnnouncement('Drums are in.');
      return;
    }
    armDwellTimer(remaining);
  }, [armDwellTimer, clearDwellTimer]);

  // ---------- reveal: world + first painted frame -> 280 ms veil, 680 ms fade, then t advances ----------

  // One-shot: started by a ref so the timers survive the stage re-renders they cause.
  useEffect(() => {
    if (revealStartedRef.current) return;
    if (loadState !== 'ready' || !visualReady || !hasWorld) return;
    revealStartedRef.current = true;
    setAnnouncement('Your moment is ready.');

    // The dwell clock starts at the reveal: 20 s later the drum layer fades in (v1.1.0). It only
    // opens the drum gate — the lane, the chords and the seed never move.
    revealStartedAtRef.current = performance.now();
    dwellDeadlineAtRef.current = revealStartedAtRef.current + DEFAULT_DWELL_THRESHOLD_SEC * 1000;
    armDwellTimer(DEFAULT_DWELL_THRESHOLD_SEC * 1000);

    if (reducedMotion) {
      setStage(3);
      return;
    }
    setStage(1);
    revealTimersRef.current = [
      window.setTimeout(() => setStage(2), REVEAL_VEIL_MS),
      window.setTimeout(() => setStage(3), REVEAL_FADE_MS),
    ];
  }, [loadState, visualReady, hasWorld, reducedMotion, armDwellTimer]);

  useEffect(
    () => () => {
      revealTimersRef.current.forEach((id) => window.clearTimeout(id));
      revealTimersRef.current = [];
      clearDwellTimer();
    },
    [clearDwellTimer],
  );

  // Focus lands on the posted heading only when focus was inside the submitting form.
  useEffect(() => {
    if (post.status === 'posted' && focusPostedHeadingRef.current) {
      focusPostedHeadingRef.current = false;
      postedHeadingRef.current?.focus();
    }
  }, [post.status]);

  // ---------- message editing + typing rhythm (PLAN Q13: same box, no sliders) ----------

  const commitText = useCallback((value: string, inputType?: string) => {
    if (composingRef.current) return;
    if (lastCommittedRef.current === value) return;
    lastCommittedRef.current = value;
    setMessage(value);
    if (!recorderRef.current) recorderRef.current = new RhythmRecorder();
    setRhythm(recorderRef.current.record({ atMs: performance.now(), value, inputType }));
    setPost((current) => (current.status === 'error' ? { status: 'idle' } : current));
  }, []);

  const handleMessageInput = useCallback(
    (value: string, inputType?: string) => {
      commitText(value, inputType);
    },
    [commitText],
  );

  const handleMessageFocus = useCallback(() => {
    composingRef.current = false;
    // The first change after refocusing starts a new capture; the old rhythm stays until then.
    recorderRef.current?.restartOnNextChange();
  }, []);

  const handleMessageBlur = useCallback(() => {
    setFieldTouched(true);
  }, []);

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleCompositionEnd = useCallback(
    (value: string) => {
      composingRef.current = false;
      commitText(value, 'insertCompositionText');
    },
    [commitText],
  );

  // ---------- mute ----------

  const handleToggleMute = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    // Only a real click may unlock the score: a script-dispatched click is not a gesture, so it
    // neither flips the mute preference nor starts audio (src/lib/trusted-input.ts).
    if (!isTrustedInput(event)) return;
    setMuted((current) => {
      const next = !current;
      writeMutedPreference(next);
      const audio = audioRef.current;
      if (audio) {
        audio.setMuted(next);
        // This click is itself the trusted gesture: retry audio activation directly.
        if (!next) audio.startFromGesture();
      }
      return next;
    });
  }, []);

  // ---------- clock test (`?clock=`): preview only, never a public stamp ----------

  const replaceClockParam = useCallback((hour: number | null) => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (hour === null) url.searchParams.delete('clock');
    else url.searchParams.set('clock', hour.toFixed(1));
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const handleClockChange = useCallback(
    (hour: number) => {
      const clamped = roundTenth(hour);
      setClockTest({ active: true, hour: clamped });
      replaceClockParam(clamped);
    },
    [replaceClockParam],
  );

  const exitClockTest = useCallback(() => {
    setClockTest({ active: false, hour: 0 });
    replaceClockParam(null);
  }, [replaceClockParam]);

  const enterClockTest = useCallback(() => {
    if (!world) return;
    const hour = roundTenth(world.world_inputs.time_of_day);
    setClockTest({ active: true, hour });
    replaceClockParam(hour);
  }, [world, replaceClockParam]);

  // ---------- posting ----------

  const trimmedCount = trimmedCodePointCount(message);
  const overLimit = trimmedCount > MESSAGE_MAX_CODE_POINTS;
  const messageValid = trimmedCount >= 1 && !overLimit;
  const stageDone = stage === 3;
  const posting = post.status === 'submitting';
  const artReady = loadState === 'ready' && visualReady && !!recipe && stageDone;
  const canPost = artReady && messageValid && !posting && !clockTest.active && !frozenMoment;

  let helperText = 'Your message will be public on the board.';
  if (clockTest.active) helperText = 'Exit the clock test to post your moment.';
  else if (!artReady) helperText = 'You can post when your moment is ready.';
  else if (trimmedCount === 0) helperText = 'Write a message to post your moment.';
  else if (overLimit) helperText = 'Keep your message to 140 characters or fewer.';

  const handlePost = useCallback(async () => {
    if (!canPost || !world || !canvasRef.current) return;
    const capture = canvasRef.current.captureAtCurrentTime();
    if (!capture) {
      setPost({ status: 'error', error: 'Your moment wasn’t posted. Try again.' });
      return;
    }

    const w = world.world_inputs;
    const text = normalizeMessageText(message).trim();
    // Time on the page before posting, in seconds, to the millisecond — stored with the moment so
    // replay rebuilds the same drum timeline. The reveal started the clock.
    const dwellStartedAt = revealStartedAtRef.current;
    const dwellSec = dwellStartedAt === null ? 0 : Math.max(0, Math.round((performance.now() - dwellStartedAt) * 1000) / 1e6);
    const raw_inputs = {
      time_of_day: w.time_of_day,
      local_time_label: w.local_time_label,
      tz: w.tz,
      temperature_c: w.temperature_c,
      cloud_cover_pct: w.cloud_cover_pct,
      rain_mm: w.rain_mm,
      wind_kph: w.wind_kph,
      wind_dir_deg: w.wind_dir_deg,
      weather_code: w.weather_code,
      city: w.city,
      country: w.country,
      lat: w.lat,
      lon: w.lon,
      message: text,
      rhythm: rhythm ?? neutralRhythm(),
      moon_phase: w.moon_phase,
      season: w.season,
      rare_flags: w.rare_flags,
      snapshot_t: capture.snapshot_t,
      device_type: deviceType,
      dwell_threshold_sec: DEFAULT_DWELL_THRESHOLD_SEC,
      dwell_sec: dwellSec,
    };

    const active = typeof document === 'undefined' ? null : document.activeElement;
    const focusWasInForm = active === messageRef.current || active === postButtonRef.current;

    // Captured at this click: the recipe the saved record will carry, its effective drum gate
    // included. The live dwell timer stops here — if the 201 lands after the 20 s threshold, the
    // confirmation must still sound the way the record does, not the way the draft timer would.
    const savedRecipe = buildRecipe(raw_inputs);
    const savedDrumsOn = !!(savedRecipe.sound && savedRecipe.sound.dwell && savedRecipe.sound.dwell.drumsOn);
    clearDwellTimer();

    setPost({ status: 'submitting' });
    try {
      const response = await fetch('/api/moments', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raw_inputs,
          generator_version: activeRecipe?.generatorVersion ?? LATEST_GENERATOR_VERSION,
          snapshot_data_url: capture.snapshot_data_url,
          thumbnail_data_url: capture.thumbnail_data_url,
        }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; code?: string; error?: string; moment?: PublicMoment }
        | null;

      if (response.status === 201 && payload && payload.moment) {
        const moment = payload.moment;
        // The confirmation plays the record captured at the click: the same raw_inputs the
        // server stored, with the gate captured at the click pinned (`savedDrumsOn`). The live
        // dwell timer is already cleared, so a 201 that lands after the 20 s threshold cannot let
        // the confirmation gain drums the saved record does not have.
        audioRef.current?.updateRecipe(savedRecipe);
        audioRef.current?.freezeDrums(savedDrumsOn);
        focusPostedHeadingRef.current = focusWasInForm;
        setPost({ status: 'posted', posted: moment, snapshotDataUrl: capture.snapshot_data_url });
        setYourMoments((list) => (list.some((item) => item.id === moment.id) ? list : [toYourMoment(moment), ...list]));
        setAnnouncement('Moment posted.');
        return;
      }

      // The draft is still a draft: put it back on its live dwell clock.
      resumeDwellClock();
      const code = payload && typeof payload.code === 'string' ? payload.code : undefined;
      setPost({ status: 'error', error: postErrorCopy(code, response.status) });
      if (code === 'LINK_BLOCKED' || code === 'SLUR_BLOCKED') {
        messageRef.current?.focus();
      }
    } catch {
      resumeDwellClock();
      setPost({ status: 'error', error: 'Your moment wasn’t posted. Try again.' });
    }
  }, [canPost, world, message, rhythm, activeRecipe, deviceType, clearDwellTimer, resumeDwellClock]);

  // ---------- derived view state ----------

  const loaderStatus: LoaderStatus = loadState === 'error' ? 'error' : loadState === 'slow' ? 'slow' : 'loading';
  const motionPaused = motionChoice ?? reducedMotion;
  const canvasPaused = !stageDone || motionPaused;
  const canvasFixedTime = frozenMoment ? frozenMoment.raw_inputs.snapshot_t : null;
  const explanations = (activeRecipe?.explanations as ExplanationRow[] | undefined) ?? null;
  const soundExplanation = (activeRecipe?.soundExplanation as SoundExplanation | undefined) ?? null;
  const rareFlags = activeRecipe?.rareTraits ?? null;
  const weatherFallback = world?.world_inputs.weather_source === 'fallback';
  const revealed = stageDone;

  const handleRetry = useCallback(() => {
    revealTimersRef.current.forEach((id) => window.clearTimeout(id));
    revealTimersRef.current = [];
    clearDwellTimer();
    revealStartedAtRef.current = null;
    dwellDeadlineAtRef.current = null;
    audioRef.current?.resetDrumsGate();
    revealStartedRef.current = false;
    setStage(0);
    setVisualReady(false);
    setAttempt((count) => count + 1);
  }, [clearDwellTimer]);

  const handleFirstFrame = useCallback(() => {
    setVisualReady(true);
  }, []);

  const handleEngineError = useCallback(() => {
    setLoadState('error');
  }, []);

  const handleToggleMotion = useCallback(() => {
    setMotionChoice(!motionPaused);
  }, [motionPaused]);

  const controls = frozenMoment ? null : (
    <>
      <button type="button" className="text-button" onClick={handleToggleMotion} data-motion-toggle="1">
        {motionPaused ? 'Resume motion' : 'Pause motion'}
      </button>
      {clockTest.active ? (
        <ClockSlider hour={clockTest.hour} onChange={handleClockChange} onExit={exitClockTest} />
      ) : null}
    </>
  );

  return (
    <>
      {/* Inline, so it ships with the HTML instead of a chunk: the first trusted gesture on the
          already-visible message box counts even if the Next client chunks are still loading.
          It records the gesture and unlocks an AudioContext inside it (src/lib/first-gesture.js);
          the score adopts both from `attachGestureUnlock()`. Nothing here plays without a gesture. */}
      <script
        data-moment-first-gesture="1"
        dangerouslySetInnerHTML={{ __html: firstGestureBootstrapScript() }}
      />
      <VendorScripts />
      <div className="shell" data-reduced={reducedMotion ? '1' : '0'} data-stage={stage}>
        <header className="site-header">
          <Link href="/" className="wordmark" prefetch={false}>
            Moment
          </Link>
          {/* /board and /m/[id] land with M4b; no prefetch until those routes exist so a
              missing route can never log a failed request on load. */}
          <Link href="/board" className="nav-link" prefetch={false}>
            Board
          </Link>
          <span className="header-spacer" />
          <AudioToggle muted={muted} onToggle={handleToggleMute} />
        </header>

        <main>
          <section
            className="stage"
            data-stage={stage}
            aria-label={frozenMoment ? `Saved artwork for ${frozenMoment.stamp}` : 'Your moment'}
          >
            <div className="stage-canvas">
              <MomentCanvas
                key={attempt}
                ref={canvasRef}
                recipe={activeRecipe}
                paused={canvasPaused}
                fixedTimeSeconds={canvasFixedTime}
                onFirstFrame={handleFirstFrame}
                onError={handleEngineError}
              />
            </div>
            {frozenMoment && post.snapshotDataUrl ? (
              <img
                className="stage-snapshot"
                src={post.snapshotDataUrl}
                width={800}
                height={1000}
                alt={`Saved artwork for ${frozenMoment.stamp}`}
              />
            ) : null}
            {!stageDone ? <VinylLoader status={loaderStatus} onRetry={handleRetry} /> : null}
          </section>

          {frozenMoment ? (
            <div className="posted-block" role="group" aria-labelledby="posted-heading">
              <h2 className="section-title" id="posted-heading" tabIndex={-1} ref={postedHeadingRef}>
                Moment posted.
              </h2>
              <OwnershipStamp stamp={frozenMoment.stamp} flags={frozenMoment.flags} />
              <RareBadges flags={frozenMoment.flags} />
              <Link className="text-link" href={`/m/${frozenMoment.id}`} prefetch={false}>
                View posted moment
              </Link>
            </div>
          ) : null}

          <ExplanationEditor
            explanations={explanations}
            sound={soundExplanation}
            mode={frozenMoment ? 'summary' : 'draft'}
            message={message}
            messageRef={messageRef}
            onMessageInput={handleMessageInput}
            onMessageFocus={handleMessageFocus}
            onMessageBlur={handleMessageBlur}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            editLocked={posting}
            invalid={fieldTouched && (trimmedCount === 0 || overLimit)}
            describedBy="message-effect message-counter post-helper"
            controls={controls}
            badges={rareFlags}
            weatherFallback={weatherFallback}
            revealed={revealed}
          />

          {!frozenMoment ? (
            <div className="post-block reveal-fade" data-revealed={revealed ? '1' : '0'}>
              <button
                type="button"
                ref={postButtonRef}
                className="cta"
                aria-disabled={!canPost ? true : undefined}
                aria-busy={posting ? true : undefined}
                onClick={handlePost}
              >
                {posting ? 'Posting…' : 'Post moment'}
              </button>
              <p className="post-helper" id="post-helper">
                {helperText}
              </p>
              {post.status === 'error' && post.error ? (
                <p className="post-error" role="alert">
                  {post.error}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="reveal-fade" data-revealed={revealed ? '1' : '0'}>
            <YourMomentsStrip moments={yourMoments} />
          </div>

          {hasWorld && !clockTest.active && !frozenMoment ? (
            <footer className="site-footer reveal-fade" data-revealed={revealed ? '1' : '0'}>
              <button type="button" className="text-button footer-button" onClick={enterClockTest}>
                Test the clock
              </button>
            </footer>
          ) : null}
        </main>

        <p className="visually-hidden" role="status" aria-live="polite">
          {announcement}
        </p>
      </div>
    </>
  );
}
