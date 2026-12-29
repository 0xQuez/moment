# Owner feedback — 2026-12-29

## Sound (priority)
The current music/sound must change completely. Owner's words: "the music needs to change completely lol. the current sounds are discomforting."

Status: project stopped. Sound rework is the first task when Moment resumes.

What the v1 score does now (`src/audio/cathedral.js`):
- Drone: 3 detuned oscillators (sine/triangle) at 110 Hz into a slow lowpass.
- Pads: 4 layers at semitones 0, 7, 12, 19 above the root (open fifths, no third) with 3 voices each, detuned +6/+2 cents.
- Choir: pink noise through 3 formant bandpass filters, LFO-modulated.
- Shimmer: high sine at +19 semitones; rumble: brown noise lowpassed at 120 Hz.
- Reverb wet 0.3, decay up to 12 s; breathing gains via LFOs.

Likely causes of the discomfort: hollow open-fifth voicings with no major/minor third, audible beating from detuned voices, formant-filtered noise that reads as a breathy/ghostly voice, high shimmer + sub rumble, long reverb wash.

## Sound direction v2 (owner, 2026-12-29)

Vibe: "a vinyl bar on a weekday evening" — the sound you walk into. Genres to draw from:
- soul jazz
- jazz funk
- Japanese city pop
- mellow groove
- soft house
- boom-bap

This replaces the cathedral-pad score. The vinyl record at the start is now literal: the site plays a record, not an ambient wash.

Constraints that still hold: synthesized only, no audio files, deterministic from the recipe, no melody or lyrics generated from the message.
New elements this allows: drum patterns (boom-bap / soft house), bass lines, electric-piano / Rhodes-like chords (maj7, m9, add9), wah/filter, vinyl crackle and wow-flutter, sample-free but groove-based.
Open points to settle with the owner at resume:
1. Does each moment pick ONE genre from the six by the recipe, or blend two?
2. The SPEC.md "Sound" section says cinematic/cathedral. Mark it superseded by this direction.
3. Should drums be in every moment, or only some genres?

UPDATE 2026-12-29: SPEC.md and PLAN.md now carry the sound revision. Decided: device type rejoins the inputs; lane selection is a deterministic weighted mix of all visitor inputs; time spent gates a drum layer after a dwell threshold. Remaining open points are in PLAN.md ("Owner amendments (sound)").
