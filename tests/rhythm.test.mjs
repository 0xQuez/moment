// Moment — typing-rhythm capture unit tests (design-spec §5, PLAN Q13).
//
// Run: npm run test:unit   (node --test tests/*.test.mjs)
//
// Covers src/lib/rhythm.ts (typed edits in the message box re-record the rhythm; no sliders)
// and the hand-off into the engine (the recorded telemetry is what the recipe reads).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_KEY_INTERVALS,
  MESSAGE_MAX_CODE_POINTS,
  RhythmRecorder,
  applyRhythmChange,
  codePointCount,
  createRhythmState,
  neutralRhythm,
  normalizeMessageText,
  restartOnNextChange,
  trimmedCodePointCount,
} from '../src/lib/rhythm.ts';
import { buildRecipe } from '../src/engine/gen-v1.js';

const type = (state, atMs, value, inputType = 'insertText') => applyRhythmChange(state, { atMs, value, inputType });

test('rhythm: the first committed change opens a capture with no interval yet', () => {
  const state = type(createRhythmState(), 1000, 'h');
  assert.deepEqual(state.rhythm, { duration_ms: 0, key_intervals_ms: [], backspaces: 0, char_count: 1 });
  assert.equal(state.startMs, 1000);
  assert.equal(state.lastMs, 1000);
});

test('rhythm: each later change appends the gap since the previous one and extends the duration', () => {
  let state = createRhythmState();
  state = type(state, 1000, 'h');
  state = type(state, 1120, 'he');
  state = type(state, 1290, 'hel');
  assert.deepEqual(state.rhythm, { duration_ms: 290, key_intervals_ms: [120, 170], backspaces: 0, char_count: 3 });
});

test('rhythm: the interval list keeps only the last 140 gaps', () => {
  let state = createRhythmState();
  for (let i = 0; i < 200; i++) {
    state = type(state, 1000 + i * 50, `m${'x'.repeat(i + 1)}`);
  }
  assert.equal(state.rhythm.key_intervals_ms.length, MAX_KEY_INTERVALS);
  assert.equal(MAX_KEY_INTERVALS, 140);
  // Every gap was 50 ms, so the slice is the last 140 of them and the duration covers all 199.
  assert.equal(state.rhythm.key_intervals_ms.every((gap) => gap === 50), true);
  assert.equal(state.rhythm.duration_ms, 199 * 50);
  assert.equal(state.rhythm.char_count, 201);
});

test('rhythm: deletions count as backspaces (desktop backspace, forward delete and mobile deleteContentBackward)', () => {
  let state = createRhythmState();
  state = type(state, 0, 'aa');
  state = type(state, 100, 'a', 'deleteContentBackward');
  state = type(state, 200, 'ab', 'insertText');
  state = type(state, 300, 'a', 'deleteContentBackward');
  state = type(state, 400, 'ac', 'insertText');
  state = type(state, 500, 'a', 'deleteContentForward');
  assert.equal(state.rhythm.backspaces, 3);
  assert.equal(state.rhythm.char_count, 1);
});

test('rhythm: a plain length drop with no inputType is also a backspace', () => {
  let state = type(createRhythmState(), 0, 'hello');
  state = applyRhythmChange(state, { atMs: 100, value: 'hell' });
  assert.equal(state.rhythm.backspaces, 1);
  assert.deepEqual(state.rhythm.key_intervals_ms, [100]);
});

test('rhythm: clearing the draft returns the rhythm to neutral and the next text starts fresh', () => {
  let state = type(createRhythmState(), 0, 'abc');
  state = type(state, 100, 'abcd');
  assert.ok(state.rhythm);

  state = type(state, 300, '', 'deleteContentBackward');
  assert.equal(state.rhythm, null);
  assert.equal(state.startMs, null);
  assert.deepEqual(state.intervals, []);

  state = type(state, 5000, 'z');
  assert.deepEqual(state.rhythm, { duration_ms: 0, key_intervals_ms: [], backspaces: 0, char_count: 1 });
});

test('rhythm: whitespace-only text is neutral, like an empty draft', () => {
  let state = type(createRhythmState(), 0, 'abc');
  state = type(state, 100, '   ', 'deleteContentBackward');
  assert.equal(state.rhythm, null);
});

test('rhythm: a whole-draft replacement starts a new capture instead of mixing the two drafts', () => {
  let state = type(createRhythmState(), 0, 'hello world');
  state = type(state, 120, 'hello world!');
  assert.equal(state.rhythm.key_intervals_ms.length, 1);

  state = type(state, 9000, 'fresh draft');
  assert.deepEqual(state.rhythm.key_intervals_ms, []);
  assert.equal(state.rhythm.duration_ms, 0);
  assert.equal(state.startMs, 9000);
  assert.equal(state.rhythm.char_count, 11);
});

test('rhythm: editing inside the draft is not mistaken for a replacement', () => {
  let state = type(createRhythmState(), 0, 'hello world');
  state = type(state, 120, 'hello brave world', 'insertText'); // inserted in the middle
  assert.equal(state.rhythm.key_intervals_ms.length, 1);
  state = type(state, 240, 'hello brave wrld', 'deleteContentBackward'); // deleted in the middle
  assert.equal(state.rhythm.key_intervals_ms.length, 2);
  assert.equal(state.rhythm.backspaces, 1);
});

test('rhythm: refocusing keeps the old rhythm until the next change, then starts a new capture', () => {
  const recorder = new RhythmRecorder();
  assert.equal(recorder.rhythm, null);
  recorder.record({ atMs: 0, value: 'hi', inputType: 'insertText' });
  recorder.record({ atMs: 100, value: 'hi there', inputType: 'insertText' });
  const before = recorder.rhythm;
  assert.deepEqual(before.key_intervals_ms, [100]);

  recorder.restartOnNextChange();
  assert.deepEqual(recorder.rhythm, before, 'the prior rhythm is kept until the first change after refocus');

  recorder.record({ atMs: 60_000, value: 'hi there again', inputType: 'insertText' });
  assert.deepEqual(recorder.rhythm.key_intervals_ms, []);
  assert.equal(recorder.rhythm.duration_ms, 0);
  assert.equal(recorder.rhythm.char_count, 14);
});

test('rhythm: a pause is recorded as an interval when the next change arrives (no idle timer)', () => {
  let state = type(createRhythmState(), 0, 'a');
  state = type(state, 950, 'ab');
  assert.deepEqual(state.rhythm.key_intervals_ms, [950]);
  assert.equal(state.rhythm.duration_ms, 950);
});

test('rhythm: char_count is the trimmed Unicode code-point count, CRLF normalised', () => {
  let state = type(createRhythmState(), 0, '  héllo 🎉  ');
  assert.equal(state.rhythm.char_count, 7); // h é l l o ␠ 🎉 (the emoji is one code point)
  state = type(state, 50, 'a\r\nb');
  assert.equal(state.rhythm.char_count, 3);
  assert.equal(trimmedCodePointCount('  hi  '), 2);
  assert.equal(trimmedCodePointCount('🎉🎉'), 2);
  assert.equal(codePointCount('🎉'), 1);
  assert.equal(normalizeMessageText('a\r\nb\rc'), 'a\nb\nc');
  assert.equal(MESSAGE_MAX_CODE_POINTS, 140);
});

test('rhythm: neutralRhythm is a zeroed telemetry object with its own array', () => {
  const a = neutralRhythm();
  const b = neutralRhythm();
  assert.deepEqual(a, { duration_ms: 0, key_intervals_ms: [], backspaces: 0, char_count: 0 });
  a.key_intervals_ms.push(1);
  assert.deepEqual(b.key_intervals_ms, []);
});

test('rhythm: a pure restartOnNextChange never mutates the previous state', () => {
  const state = type(createRhythmState(), 0, 'a');
  const restarted = restartOnNextChange(state);
  assert.equal(state.restartOnNext, false);
  assert.equal(restarted.restartOnNext, true);
});

test('rhythm: the recorded telemetry is what the recipe reads for the pulse and audio swells', () => {
  const recorder = new RhythmRecorder();
  const text = 'quiet ocean breeze tonight';
  let value = '';
  let at = 0;
  for (const ch of text) {
    value += ch;
    recorder.record({ atMs: at, value, inputType: 'insertText' });
    at += 85;
  }
  const rhythm = recorder.rhythm;
  assert.equal(rhythm.char_count, text.length);

  const empty = buildRecipe({ time_of_day: 13, message: text, rhythm: neutralRhythm() });
  const typed = buildRecipe({ time_of_day: 13, message: text, rhythm });

  const emptyRow = empty.explanations.find((row) => row.key === 'rhythm');
  const typedRow = typed.explanations.find((row) => row.key === 'rhythm');
  assert.equal(emptyRow.valueLabel, 'Steady pulse');
  assert.equal(typedRow.valueLabel, `${Math.round(typed.pulse.pulseRate)} beats/min`);
  assert.equal(typed.pulse.hasIntervals, true);
  assert.equal(typed.audio.pulseBpm, typed.pulse.pulseRate);
  assert.ok(typed.pulse.jitter > 0);
  // A message typed quickly pulses faster than the no-interval default of 15 BPM.
  assert.ok(typed.audio.pulseBpm > 15);
});
