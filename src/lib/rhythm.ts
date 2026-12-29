// Moment — typing-rhythm capture for the message box (design-spec §5, PLAN Q13).
//
// Editing the message re-records the rhythm automatically: no sliders, no separate control.
// The recorder only sees committed text changes (an input event after IME composition ends);
// focus, clicks, caret moves and navigation keys never count. Every time is passed in by the
// caller as `atMs`, so this module is pure and runs unchanged in Node tests.

export interface RhythmTelemetry {
  duration_ms: number;
  key_intervals_ms: number[];
  backspaces: number;
  char_count: number;
}

export const MAX_KEY_INTERVALS = 140;
export const MESSAGE_MAX_CODE_POINTS = 140;

/** CRLF / CR to LF — the same normalisation the engine applies before hashing the message. */
export function normalizeMessageText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function codePointCount(text: string): number {
  return [...text].length;
}

/** Length the 1..140 rule and the engine count: trimmed Unicode code points. */
export function trimmedCodePointCount(text: string): number {
  return codePointCount(normalizeMessageText(text).trim());
}

export function neutralRhythm(): RhythmTelemetry {
  return { duration_ms: 0, key_intervals_ms: [], backspaces: 0, char_count: 0 };
}

export interface RhythmChange {
  /** Milliseconds on any monotonic clock (performance.now() in the browser). */
  atMs: number;
  /** The textarea's committed value after the change. */
  value: string;
  /** The InputEvent's `inputType`: `deleteContentBackward`, `insertFromPaste`, … */
  inputType?: string;
}

export interface RhythmState {
  value: string | null;
  startMs: number | null;
  lastMs: number | null;
  intervals: number[];
  backspaces: number;
  restartOnNext: boolean;
  rhythm: RhythmTelemetry | null;
}

export function createRhythmState(): RhythmState {
  return { value: null, startMs: null, lastMs: null, intervals: [], backspaces: 0, restartOnNext: false, rhythm: null };
}

/**
 * The next committed change begins a new capture (called on refocus). The prior rhythm stays
 * visible until that change arrives.
 */
export function restartOnNextChange(state: RhythmState): RhythmState {
  return { ...state, restartOnNext: true };
}

function sharedPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function sharedSuffixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(a.length - 1 - i) === b.charCodeAt(b.length - 1 - i)) i++;
  return i;
}

/** A change that keeps no shared prefix or suffix with the draft replaced it wholesale. */
function replacesWholeDraft(previousTrimmed: string, nextTrimmed: string): boolean {
  if (!previousTrimmed) return false;
  return sharedPrefixLength(previousTrimmed, nextTrimmed) === 0 && sharedSuffixLength(previousTrimmed, nextTrimmed) === 0;
}

/**
 * Apply one committed text change.
 *
 * - Clearing the draft (whitespace only) returns both controls to neutral: rhythm `null`, state reset.
 * - The first change, a change after refocus, or a whole-draft replacement starts a new capture
 *   (no interval is recorded for it; the old rhythm is replaced, never mixed with the new one).
 * - Every other change appends the gap since the last change to the last 140 intervals.
 * - Deletion commits (any `delete*` input type, including mobile `deleteContentBackward`) count
 *   as backspaces; a plain length drop with no input type is treated the same way.
 * - A pause only enters when the next change arrives; there is no idle timer.
 */
export function applyRhythmChange(state: RhythmState, change: RhythmChange): RhythmState {
  const value = normalizeMessageText(change.value);
  const atMs = Number.isFinite(change.atMs) ? Math.max(0, change.atMs) : 0;
  const trimmed = value.trim();
  if (trimmed === '') return { ...createRhythmState(), value };

  const inputType = typeof change.inputType === 'string' ? change.inputType : '';
  const lengthDropped = state.value !== null && codePointCount(trimmed) < codePointCount(state.value.trim());
  const isDeletion = inputType.startsWith('delete') || (!inputType && lengthDropped);

  const previousTrimmed = state.value === null ? '' : state.value.trim();
  const startsNew = state.startMs === null || state.restartOnNext || replacesWholeDraft(previousTrimmed, trimmed);

  let startMs: number;
  let intervals: number[];
  let backspaces: number;
  if (startsNew) {
    startMs = atMs;
    intervals = [];
    backspaces = isDeletion ? 1 : 0;
  } else {
    startMs = state.startMs as number;
    const gap = Math.max(0, Math.round(atMs - (state.lastMs as number)));
    intervals = state.intervals.concat(gap).slice(-MAX_KEY_INTERVALS);
    backspaces = state.backspaces + (isDeletion ? 1 : 0);
  }

  const rhythm: RhythmTelemetry = {
    duration_ms: Math.max(0, Math.round(atMs - startMs)),
    key_intervals_ms: intervals,
    backspaces,
    char_count: codePointCount(trimmed),
  };

  return { value, startMs, lastMs: atMs, intervals, backspaces, restartOnNext: false, rhythm };
}

/** Stateful wrapper the message box drives: one recorder per textarea. */
export class RhythmRecorder {
  private state: RhythmState = createRhythmState();

  /** Call on focus: the next committed change starts a fresh capture. */
  restartOnNextChange(): void {
    this.state = restartOnNextChange(this.state);
  }

  /** Record one committed change and return the rhythm now current (null when neutral). */
  record(change: RhythmChange): RhythmTelemetry | null {
    this.state = applyRhythmChange(this.state, change);
    return this.state.rhythm;
  }

  get rhythm(): RhythmTelemetry | null {
    return this.state.rhythm;
  }

  reset(): void {
    this.state = createRhythmState();
  }
}
