# Moment v1 — locked decisions and build plan

Owner: Quez (0xquez). Date locked: 2026-12-28. Target: 3–4 working days.
Domain: https://moment.quez.tech
Repo: github.com/0xQuez/moment (public). Local repo dir: /Users/quez/claude/code/projects/moment
Vercel: project `moment`, team `0xquezs-projects` (hobby). Wildcard `*.quez.tech` already ALIASes to Vercel.
Supabase: NEW project named `moment` (do not reuse pokecard-tracker). Connector is active in Hermes (`supabase_murph-homish`); it can create the project, apply migrations, fetch API keys, list buckets. CLI `supabase` is NOT installed.

## Locked decisions (owner answers Q1–Q14)

1. **Q1 — message timeline:** Message field sits under the vinyl from frame 0. The reveal starts on the world seed. Typing adds the personal layer live. Posting freezes the final seed. Input typed during loading is kept.
2. **Q2 — purpose:** Personal challenge. v1 must prove: a site that handles traffic, blocks abuse, and recalls + serves one visitor's moment from their visit. It must help his engineering job search and be shareable.
3. **Q3 — execution:** Orchestrator reads SPEC.md + PLAN.md, produces the full plan, and creates child cards for designer / coding / research / qa / review / pm.
4. **Q4 — cut:** only the video clip is cut. (Presence and accents are handled under Q11.)
5. **Q5 — revisit:** a visitor's own revisit shows the STORED SNAPSHOT. No re-run.
6. **Q6 — board replay:** posted moments replay LIVE on tap (with sound) from stored raw inputs. If live replay fails or renders wrong, the stored snapshot stays. Nightly replay check stays.
7. **Q7 — snapshot:** the frame at the click on Post. 4:5, capped at 1600 px tall, plus a 480 px thumbnail.
8. **Q8 — traffic bar:** load test at 100 concurrent visitors on the live URL. p95 first frame under 3 s, no errors. Document the Supabase free-tier ceiling in the README.
9. **Q9 — time:** 3–4 working days max.
10. **Q10 — data:** new Supabase project `moment`; Storage bucket (public read, server-side write); presence via polling table (deferred with presence to v1.1).
11. **Q11 — scope fork A:** core depth in 3–4 days. Cut to v1.1: shared presence + live visitor count, posted-today, pointer motion, hesitation, repeat visits, language, theme, per-city reverb, WebGL shader layer, video clip. All sit on the same stored record; v1.1 adds them without a migration.
12. **Q12 — input roster:** 10 inputs (below). Device and screen were NOT in the seed. **Revised 2026-12-29: device type returns as an input into sound-lane selection (owner request). Replay stays deterministic because raw inputs are frozen at creation.**
13. **Q13 — rhythm editing:** editing the message text re-records the typing rhythm in the same box. No sliders.
14. **Q14 — defaults:** 1–140 char message trimmed; self-hosted slur list; links blocked; 5 posts/hour/IP hash; 60 page loads/min/IP hash; report button, auto-hide at 3 reports; IP hash = sha256(ip + server_salt), raw IP never stored; rare traits computed at creation and stored: full moon, local 00:00 midnight, first post of the UTC day (once globally), thunderstorm (WMO code 95–99).

**Accounts:** none. A long-lived first-party cookie holds an anonymous visitor id. Posting binds the moment to it. Revisit shows "Your moments". A link works for anyone.

## The 10 inputs — one felt effect each

| Input | Effect |
|---|---|
| Time of day (local clock, keyframed ~5,6,7.5,10,13,16,18,19,20,21) | Sky cycle, brightness, tint; base pitch and tempo (night lowers pitch toward 2/3, slows pace ~1.3x) |
| Temperature | Palette warm/cool |
| Cloud cover | Haze veil |
| Rain | Grain and spray texture density |
| Wind | Drift speed and angle |
| City (Vercel geo headers; fallback city in dev via ?city=) | Seed identity, layout variant, stamp name |
| Message (length + deterministic 6-signature mood: length, char variety, punctuation, caps ratio, emoji count, line breaks) | One "scale" control: chord width, pad layers, reverb tail, bloom size |
| Typing rhythm (speed, pauses, backspaces) | Pulse rate: audio swells and visual jitter |
| Moon phase | Halo glow radius |
| Season | Shape motif |

Rare traits add a special effect each: full moon (brighter halo + shimmer tone), local midnight (deep night chord + violet), first post of UTC day (gold stamp), thunderstorm (low rumble swell + flash).

## Pages / flow

- `/` — vinyl loader at once; reveal; moment plays; message box under it; typing = first audio gesture; small mute toggle, remembered. `?clock=` debug slider.
- Explanation/editor on the same page after reveal: one row per input (input → effect, plain words). Personal inputs (message + rhythm) editable; world inputs locked. Each change previews live.
- Post: requires message. Stores seed, raw inputs, generator version, snapshot, thumbnail, flags. Sequence number + stamp "Moment #1,284, Dania Beach, 2:36 AM".
- `/board` — cards of posted moments. Tap = live replay with sound; snapshot fallback. Report button.
- `/m/[id]` — one moment: snapshot, stamp, replay, explanation summary.
- Revisit — "Your moments" strip from the visitor cookie.
- Error path — snapshot stays on any live-replay failure; error report carries moment id, generator version, browser, error text.

## Engine rules

- `gen-v1.js` is PURE: no `Math.random`, no `Date.now()`, no network. All values come from the stored record.
- Own seeded PRNG. Same inputs + same generator version -> same parameter set. Node hash-vector tests.
- `gen-v1.js` freezes at the first post. Fixes = patch version files (`gen-v1.0.1.js`). Old moments keep their version.
- p5.js + Tone.js, pinned, self-hosted. No CDN.
- Sound: **REVISED 2026-12-29 — see "Owner amendments (sound)" below.** The cathedral drone/pad/choir score is superseded by vinyl-bar groove lanes.
- Snapshot compare pass threshold for the nightly job: mean absolute pixel difference under 2% AND palette hash match. Nightly job = GitHub Actions schedule + Playwright (Vercel cron cannot host Chromium).

## Data (Supabase)

- `moments`: id, seq, seed, raw inputs JSON (frozen), generator_version, flags, snapshot_path, thumbnail_path, stamp fields (city, local_time, tz), visitor_hash, created_at, hidden bool.
- `reports`: moment_id, reason, created_at. Auto-hide at 3.
- `rate_events`: ip_hash, action, created_at.
- Storage bucket `snapshots` (public read, server-side write).
- v1.1: `presence` (ip_hash, last_seen) + poll endpoint.

## Execution keys

- Repo public `0xQuez/moment`; push to main deploys via Vercel Git integration. Vercel CLI user is `0xquez`, team `0xquezs-projects`.
- Orchestrator creates the board cards on kanban board `moment` (this board). Telegram 1957860979 auto-subscribes to new tasks.
- Every card returns real evidence (command output, screenshot, URL). No card closes on a claim.
- Milestones: (a) repo, scaffold, engine, determinism tests; (b) visuals, sound, reveal, vinyl; (c) editor, posting, snapshot, stamp; (d) board, replay, fallback, abuse, Supabase; (e) nightly job, load test, QA desktop+mobile, README, deploy.

## Goal contract (orchestrator runs in goal mode)

**Objective:** Ship Moment v1 at https://moment.quez.tech per PLAN.md — a deterministic generative audiovisual moment that posts, freezes, and replays.
**Read first:** SPEC.md, PLAN.md, AGENTS.md
**Constraints:** gen-v1.js is pure (no Math.random, no Date.now, no network); gen-v1.js freezes after first post; no CDN; no accounts; raw IP never stored; do not delete, skip, or weaken tests; do not refactor unrelated code.
**Validate:** `npm run verify` (unit + determinism hash + snapshot diff + Playwright desktop and mobile smoke) after each change.
**Document:** Write concise, targeted docs for every change. Update README for design choices and trade-offs.
**Checkpoints:** Work in checkpoints. Log progress briefly.
**Stop when:** All 7 "Done when" checks pass on the live URL with recorded evidence, OR a change needs owner product input.

## Owner amendments (sound) — 2026-12-29

Supersedes the cathedral sound design in the original brief and the "Sound" engine rule above. SPEC.md "Sound" section is updated to match.

- **Vibe:** a vinyl bar on a weekday evening. The site plays a record, not an ambient wash.
- **Lanes:** soul jazz, jazz funk, Japanese city pop, mellow groove, soft house, boom-bap.
- **Lane selection:** deterministic weighted mix over all visitor inputs — time of day, temperature, cloud cover, rain, wind, city, message, typing rhythm, moon phase, season, AND device type. Each variable adds its own weight. One input change can change the lane. Must be provable: seed hash test vectors; the explanation screen shows the lane and each input's contribution.
- **Device type** rejoins raw inputs (Q12 amended). It is stored frozen at creation; replay uses the stored value.
- **Time spent:** new input. Drums enter after a dwell threshold. Default rule: dwell gates the drum layer ONLY; it does not change the sound lane. Store the threshold and the dwell time in `raw_inputs` so replay is exact. Live timer starts at reveal.
- **Groove elements:** drum pattern, bass, Rhodes/electric-piano chords (maj7, m9, add9), filter/wah, vinyl crackle, wow/flutter.
- Still no melody or lyrics generated from the message.

Open for resume (low-cost confirmations):
1. One lane per moment, or a blend of two?
2. Drums native to boom-bap / soft house from the start; other lanes get drums only after the dwell threshold — confirm.
3. Dwell threshold value (suggest 20 s after reveal start).
