# Moment — v1 brief (owner's original spec)

Build v1 of "Moment": a website that gives every visitor a one-of-a-kind visual and sound experience generated from who they are, where they are, and what's happening around them right now.

## Concept
A visitor lands on the site and, with no pop-ups or permission prompts, gets a generative audiovisual "moment" unique to them. Their inputs are blended into a deterministic seed (a recipe) that drives the visuals and sound. The experience is the main event. A public board of posted moments is a secondary page shown afterward.

## The recipe (inputs)
Base (the world, locked, never editable):
- Time of day in the visitor's timezone. Treat it like a video-game day/night cycle (dawn, day, dusk, night) and make it the strongest visual driver.
- Weather at their location: temperature, cloud cover, rain, wind (Open-Meteo, free, no key).
- Location: rough city/country from IP (e.g., hosting geo headers). No browser geolocation prompt.

Personal layer (editable before posting):
- The message they type.
- Their typing rhythm: speed, pauses, backspaces.

Accents (small touches): moon phase, season, sunrise/sunset, device type, screen size, dark/light mode, browser language, mouse/finger motion, hesitation before posting, repeat visits, live visitor count, moments posted today.

v1 rule: each input maps to ONE clear, noticeable effect. Fewer felt mappings beat many invisible ones.

## Sound (owner revision 2026-12-29 — replaces the original cathedral score)
Vibe: a vinyl bar on a weekday evening. The site plays a record, not an ambient wash. Draw from six genre lanes: soul jazz, jazz funk, Japanese city pop, mellow groove, soft house, boom-bap.

- Synthesized only. No audio files. No melody or lyrics generated from the message.
- The lane for each moment comes from a deterministic mix of the visitor's inputs: location/city, device type, time of day, weather, message, typing rhythm, moon phase, season. Each variable adds its own weight to the choice, so one changed input can change the sound. The mix must be provable: same inputs + same generator version = same lane. Show the derivation on the explanation screen. Cover it with seed test vectors.
- Groove elements: drum pattern, bass, electric-piano/Rhodes chords (maj7, m9, add9), filter/wah, vinyl crackle, wow and flutter.
- Time spent is a new input: if a visitor stays on the site long enough, drums start to play. Record the dwell threshold (and the entry time) in the stored raw inputs so replay stays exact.
- Must start only after a user gesture (browser autoplay rules) without feeling like a prompt.

## Visuals
Levers: palette and warmth, shapes, motion, density, texture (grain, spray-paint), light/glow, symmetry/layout. Example mappings: time of day sets brightness and sky cycle; temperature sets warm/cool palette; weather sets texture (rain becomes grain, wind becomes drift); typing rhythm sets motion speed and jitter; moon phase sets glow.
Jet Set Radio Future is a small-detail influence only (e.g., a spinning vinyl record as the loading indicator), not the main look.

## Flow
1. Slow reveal: the moment builds while the vinyl spins. Anticipation is part of it.
2. The experience plays.
3. Explanation screen: shows WHY their moment looks and sounds the way it does, input by input. This same screen is the editor. Users can change their own inputs step by step and watch each change; world inputs stay locked.
4. Posting: a moment can only be posted with a message attached (the message also feeds the seed). Posted moments are FROZEN forever.
5. Board: separate page of posted moments, each replayable.
6. Ownership stamp on every moment, e.g., "Moment #1,284, Dania Beach, 2:36 AM".
7. Rare traits get a special effect (full moon, exactly midnight, first moment of the day, thunderstorm) so people hunt and share them.

## Architecture requirements
- Deterministic generation: use our own seeded RNG (not Math.random). Same seed + inputs + generator version must always reproduce the identical moment.
- Frozen, versioned generators: gen-v1.js, gen-v2.js, etc. A version is never changed after release. Self-host all libraries and pin dependencies (no CDN links that can die).
- Store per moment: seed, every raw input captured at creation (never re-fetch live data like weather at replay time), generator version, and a rendered snapshot (image, plus short clip if feasible) saved at posting.
- Database for posted moments (suggestion: Supabase Postgres).
- Privacy: hash IP addresses; never store or display them raw.
- Abuse protection, server-side: message length limit, per-visitor rate limit, slur/link filter, report button.
- Suggested stack: p5.js (visuals), Tone.js (sound), deployed on Vercel. Swap if there's a strong reason, but document why.

## Reliability (the bugs that matter)
The only unacceptable bugs are ones that stop someone from seeing or revisiting their moment: failure to load, blank screen, frozen render, or the wrong moment playing on replay.
- If live replay fails, fall back to the saved snapshot.
- Error reporting that captures moment ID, generator version, and browser.
- Nightly job that replays a sample of posted moments and compares them against their snapshots.
- "Can't play" fixes ship as patch versions (v1.0.1) and must be verified to render identically to the snapshots. Never change how an existing moment looks; baked-in visual quirks stay.

## Done when
- A visitor on desktop and mobile gets a moment within a few seconds with zero prompts.
- Two visitors at different times/places/weather get visibly and audibly different moments; changing a single personal input produces a noticeable change.
- The explanation/editor screen accurately describes each input's effect.
- Posting requires a message, freezes the moment, stamps it, and it appears on the board.
- Replaying any posted moment reproduces it exactly, verified against its snapshot.
- Abuse limits and IP hashing are in place.
- Deployed at a public URL, with a README explaining the design choices and trade-offs (versioned generators, snapshots, determinism, privacy).

## Reference notes from G. Taylor McKnight (@taylor_)
- taylor.fyi: room driven by live sky, weather (Open-Meteo), sun/moon position and moon phase computed in-browser, and shared visitor presence over WebSocket. Closest match to Moment's spirit.
- lsvp.com: day/night cycle that blends between hour keyframes (~5, 6, 7.5, 10, 13, 16, 18, 19, 20, 21) on the visitor's local clock, each with its own tint. Has a ?clock debug slider. Build the same for Moment.
- taylor.fyi/fireworks: per-city reverb built in code; audio starts on the first tap with no prompt; a loading frame shows immediately and taps during loading are kept.
- imd.fun: generative ambient score with no audio files (detuned oscillator drone, lowpass filter, delay, slow loops); at night pitch drops to 2/3 and tempo slows 1.3x.

## Apply to Moment
- Day/night: keyframe blending (dawn, day, golden hour, dusk, night) on the visitor's local time, plus a ?clock debug slider.
- Location: host geo headers for the city (no geolocation prompt). Weather and sun/moon computed for that city.
- Cathedral sound: synthesized, no audio files. Long algorithmic reverb whose length and tone come from the recipe; a detuned drone and slow filtered pad layers; night lowers pitch and slows pace; optionally each place gets its own reverb. **Superseded 2026-12-29 — see the Sound section above (vinyl-bar sound revision).**
- Audio starts on the first gesture anywhere (typing the message counts). Small mute toggle, choice remembered. Never show an "enable sound" dialog.
- Slow reveal: vinyl loader appears instantly, and input during loading is kept.
- Light shared presence, e.g. "N people here now" or faint traces of others' moments.
- Stack: p5.js + Tone.js is fine for v1. If glow/light needs more, add a small WebGL shader layer instead of moving everything to three.js.
