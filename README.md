# Moment

A website that gives every visitor a one-of-a-kind visual and sound experience, generated from
who they are, where they are, and what is happening around them right now. The brief is
[`SPEC.md`](./SPEC.md); the locked decisions are [`PLAN.md`](./PLAN.md); the rules for changing
this repo are [`AGENTS.md`](./AGENTS.md).

Status: **v1 feature-complete on `main` (engine + API + `/` + `/board` + `/m/[id]` + a passing
Playwright suite)**. `src/engine/` is complete for generator `v1.0.0` and covered by the
determinism suite; the `/api/*` routes, Open-Meteo weather, geo resolution, Supabase persistence +
Storage uploads and the abuse/privacy controls are in; `/` runs the frame-zero vinyl loader, the
p5 artwork, the synthesized Tone.js score, the inline ten-row editor, the `?clock=` test,
posting/freeze/ownership stamp and the revisit strip; `/board` and `/m/[id]` replay posted moments
live from their frozen records with a snapshot compatibility gate, a bulletproof fallback to the
saved image and client error reporting; `npm run verify` runs the unit + determinism suites, the
production build and a Desktop + Mobile Playwright suite against the built server. Deploy, the
nightly replay job and the load test are M5.

## What is here

| Path | What it is |
| --- | --- |
| `src/engine/prng.js` | Pure JS SHA-256, `hashString()`, sfc32 `createPrng()`, seeded `makeNoise2D()`. |
| `src/engine/astro.js` | Moon phase from a UTC ISO string, season from month+latitude, local-midnight test. |
| `src/engine/gen-v1.js` | `deriveSeed`, `buildRecipe`, `renderFrame` and the ten-input maths. **Frozen after the first post.** |
| `src/engine/tokens-v1.js` | Frozen copy of the design tokens the engine consumes (generated; see below). |
| `src/engine/registry.js` | `getGenerator(version)` → the module that renders that version. |
| `src/lib/abuse.ts` | IP/visitor hashing, `moment_vid` cookie, message filter (length, links, slurs), rolling-window rate limits. |
| `src/lib/weather.ts` | Open-Meteo client (2.5 s timeout, 10 min TTL cache, in-flight de-dupe, stale/fallback) + `?city=` table. |
| `src/lib/geo.ts` | `?city=` override → Vercel geo headers → Dania Beach fallback. |
| `src/lib/moment-record.ts` | Sanitises `raw_inputs`, re-derives seed / palette hash / rare traits, public DTOs, stamp URLs. |
| `src/lib/images.ts` | Snapshot + thumbnail data-URL validation (PNG/WebP magic bytes, size caps). |
| `src/lib/clock.ts` | Timezone wall clock, 12-hour labels, `Moment #1,284, Dania Beach, 2:36 AM`. |
| `src/lib/supabase-server.ts` | Server-only service_role Supabase client (never imported by client components). |
| `src/lib/rhythm.ts` | Typing-rhythm capture for the message box: last 140 intervals, backspaces, trimmed code points, restart rules, `RhythmRecorder`. |
| `src/lib/snapshot.ts` | 4:5 snapshot (800x1000) + thumbnail (384x480) data-URL capture from the pure renderer, `snapshot_t` to 3 decimals. |
| `src/lib/snapshot-gate.ts` | The replay compatibility gate: `SNAPSHOT_DIFF_THRESHOLD` (0.02), `meanAbsDiffNormalized()`, `compareWithStoredSnapshot()` (rendered frame vs the saved snapshot). |
| `src/lib/use-muted.ts` | `useMutedPreference()` hook shared by `/board` and `/m/[id]` (same `moment_muted` key `/` uses). |
| `src/lib/vendor-client.ts` | Local `/vendor/*` script loader (one shared promise per bundle) + the p5 i18n fetch guard. |
| `src/lib/prefs.ts` | `moment_muted` localStorage preference. |
| `src/lib/types.ts` | Client-side types (type-only module, never emits runtime code). |
| `src/audio/cathedral.js` | The synthesized score: detuned drone, pad layers, choir formants, `Tone.Reverb`, pulse + swell LFOs, three rare accents; gesture unlock, mute, live `updateRecipe`, `dispose`. |
| `src/components/` | `VendorScripts`, `VinylLoader` (+ `VinylRecord`), `MomentCanvas`, `AudioToggle`, `ClockSlider`, `ExplanationEditor`, `OwnershipStamp`, `RareBadges`, `YourMomentsStrip`, `ReplayPlayer` (+ its error boundary), `ReportButton`, `SiteHeader`, `MomentDetail`, `MomentLoadError`. |
| `src/app/page.tsx` | The `/` experience: frame-0 layout, reveal, editor, clock test, posting/freeze/stamp, revisit strip. |
| `src/app/board/page.tsx` | `/board`: 24-per-page gallery from `/api/moments`, `Load more`, one live player at a time, Report. |
| `src/app/m/[id]/page.tsx` | `/m/[id]`: the frozen record read server-side (`notFound()` when missing/hidden), the ten stored explanation rows computed with the moment's own generator version. |
| `src/app/not-found.tsx` | 404: `This moment isn’t available.` + `Back to board`. |
| `src/app/globals.css` | Base styles; token values mirror `docs/design-tokens.json` (asserted by `tests/ui.test.mjs`). |
| `src/app/api/*` | `world`, `moments` (GET/POST), `moments/[id]`, `moments/[id]/report`, `errors`. |
| `public/vendor/` | Byte-identical `p5.min.js` + `Tone.js` plus their licence files. |
| `scripts/sync-vendor.mjs` | Copies the bundles out of `node_modules`, asserts SHA-256, writes `docs/vendor-pins.json`. |
| `scripts/sync-engine-tokens.mjs` | Regenerates `src/engine/tokens-v1.js` from `docs/design-tokens.json`. |
| `tests/determinism.test.mjs` | Purity, golden hash vectors, ten-input sensitivity, rare traits, day/night, renderer, pins. |
| `tests/abuse.test.mjs` | Hashing, cookies, message filter, rate limits, clock/stamp, weather cache/fallback, image validation. |
| `tests/rhythm.test.mjs` | Typing-rhythm rules (intervals, 140 cap, backspaces, clear/replace/refocus, pauses) and the hand-off into `buildRecipe`. |
| `tests/snapshot-gate.test.mjs` | The 2% threshold and the exact mean-absolute-difference arithmetic the browser gate runs. |
| `tests/ui.test.mjs` | Snapshot geometry + `snapshot_t` rounding, CSS-vs-design-token sync, p5 i18n pin, audio module import-safety. |
| `tests/e2e/smoke.spec.ts` | The Desktop + Mobile Playwright suite (10 tests per project): `/` first paint, two worlds, message edit, posting, `?verifySnapshot=1` pixel diff, `?forceReplayError=1`, revisit strip, live replay, report dialog, board playback. |
| `tests/e2e/{db,helpers}.ts`, `global-{setup,teardown}.ts` | E2E bookkeeping: clear the local rate-limit budget, delete the run's synthetic moments, probes, canvas sampling, pixel diff. |
| `playwright.config.ts` | Two projects (1280x800, 390x844), `next start` on :3100, workers 1. |
| `docs/design-spec.md` | The visual/UI spec the engine implements (sections 2, 3, 5). |
| `docs/research-pins.md` | Library pins, Open-Meteo contract, Vercel geo headers, slur filter. |

## Commands

```bash
npm install              # exact pins only (no ^ or ~ anywhere in package.json)
npm run sync-vendor      # re-copy p5/Tone from node_modules, verify sha256, rewrite docs/vendor-pins.json
npm run test:determinism # the engine suite: purity + golden hashes + sensitivity + renderer
npm run test:unit        # every tests/*.test.mjs
npm run build            # next build (turbopack + TypeScript)
npm run test:e2e         # Playwright desktop (1280x800) + mobile (390x844) against the built app
npm run verify           # test:unit && build && test:e2e — the gate for any change
npm run dev              # dev server on :3000
```

`npm run test:e2e` boots the production build itself (`next start` on **:3100**, so a dev server
left on :3000 can never be tested by accident), needs `.env.local` (Supabase + `IP_HASH_SALT`) and
a Chromium binary (`npx playwright install chromium` once per machine). It writes to the real
Supabase project on purpose — that is how persistence, Storage and the API are proven — and
`tests/e2e/global-teardown.ts` deletes every moment it posted (message prefixed `e2e-smoke`)
together with its Storage objects, reports and replay-error rows. `global-setup.ts` clears
`rate_events` first, because the per-IP posting limit (5/hour) would otherwise make a second
`npm run verify` inside an hour fail on itself.

`npm run test:determinism` prints the golden `seed` and `paletteHash` for the three fixtures in
`tests/fixtures.mjs` on every run.

## Pins

| Package | Version | Why this exact version |
| --- | --- | --- |
| `next` | `16.5.3` | App Router + Turbopack; current stable. |
| `react` / `react-dom` | `19.3.1` | Required peer of Next 16. |
| `p5` | `2.4.0` | Recommended in `docs/research-pins.md`: 9 of 11 hashable 2D blocks render pixel-identically to 1.11.13, v2 ships its own types, and 1.x is unmaintained upstream. |
| `tone` | `15.1.22` | Latest stable; `next` (15.5.90) is an unreleased preview. |
| `@supabase/supabase-js` | `2.121.0` | Server-side writes only (service role). |
| `@playwright/test` | `1.63.0` | The E2E gate; dev-only, never shipped to the browser. Chromium 1243. |
| `typescript` | `5.9.3` | Last 5.x — the TypeScript Next 16 is tested against (7.x is the new native port). |
| `@types/node` | `22.20.8` | Matches the Node 22 runtime. |

The two browser bundles are copied (never fetched) by `scripts/sync-vendor.mjs`, which fails on any
version or checksum drift and records the result in [`docs/vendor-pins.json`](./docs/vendor-pins.json).
`tests/determinism.test.mjs` re-checks those checksums and fails the build if any `<script>`,
`<link>`, CSS `url()` or font CDN reference appears in `src/`, `scripts/` or `public/`.

### Renderer rules that come from the pins

- `p.createCanvas(w, h)` **then** `p.pixelDensity(1)` — p5 2.x ignores a pre-`createCanvas` density
  call and silently sizes the canvas by device pixel ratio.
- No `p.random()`, `p.noise()`, `p.randomSeed()`, `p.noiseSeed()`, `p.frameCount` or `p.millis()`
  in the engine. The suite fails the build if any of them appear.
- No `createGraphics` text (the one measured rendering difference between p5 1.x and 2.x).
- `renderFrame` paints through `p.drawingContext` only, in an `800×1000` logical space scaled to the
  buffer, and is driven by an explicit `tSeconds`.

## The engine contract (v1.0.0)

`raw_inputs` is frozen at creation and is the only input the engine ever sees:

```jsonc
{
  "time_of_day": 2.6, "local_time_label": "2:36 AM", "tz": "America/New_York",
  "temperature_c": 22.4, "cloud_cover_pct": 35, "rain_mm": 0.0,
  "wind_kph": 14.2, "wind_dir_deg": 110, "weather_code": 2,
  "city": "Dania Beach", "country": "US", "lat": 26.0523, "lon": -80.1439,
  "message": "quiet ocean breeze tonight",
  "rhythm": { "duration_ms": 4200, "key_intervals_ms": [140, 180, 95, 420], "backspaces": 1, "char_count": 25 },
  "moon_phase": 0.51, "season": "winter",
  "rare_flags": { "full_moon": true, "local_midnight": false, "first_of_utc_day": false, "thunderstorm": false },
  "snapshot_t": 4.25
}
```

- **Seed** = SHA-256 hex over `[GENERATOR_VERSION, time_of_day, temperature_c, cloud_cover_pct,
  rain_mm, wind_kph, wind_dir_deg, [city, country], message, rhythm, moon_phase, season]`. Numbers are
  rounded to 4 decimals, the hour wraps modulo 24 (so `24.0 === 0.0`), the city key is NFC-trimmed
  with the city lowercased and the country uppercased, and the message is CRLF-normalised and trimmed.
  Anything else — device, screen, viewport, language, theme, `weather_code`, `snapshot_t` — is ignored.
  The frame you captured is not part of the moment's identity.
- **Recipe** (`buildRecipe`) resolves every number the picture and the score need: `seed`,
  `generatorVersion`, `palette` + `paletteHash`, `sky` (final gradient stops), `temperatureShift`,
  `haze`, `grain`, `wind`, `layout`, `scale`, `pulse`, `halo`, `motif`, `midnightWash`, `stormFlash`,
  `audio`, `rareTraits` and the ten ordered `explanations` rows. `renderFrame(p, recipe, tSeconds, dims)`
  and the audio graph are pure consumers of that object.
- **Versioning** — `gen-v1.js` is frozen the moment the first moment is posted. A fix ships as
  `gen-v1.0.1.js` registered in `registry.js`; old records keep their version, and `getGenerator()`
  throws rather than rendering an unknown version with the wrong code.

## Design choices and trade-offs

**The engine keeps its own frozen copy of the design tokens** (`src/engine/tokens-v1.js`, generated
from `docs/design-tokens.json` by `scripts/sync-engine-tokens.mjs`). The design spec asks for a
frozen engine and for `gen-v1.js` to consume the token numbers; a runtime import of the live JSON
would let a later UI tweak silently repaint posted art. The sync test compares the copy against the
`canvas`, `keyframes`, `temperature` and `rareTraits` sections of the JSON, so drift is caught the
next time anyone runs the tests, while the UI-only sections stay free to change.

**One input never rerolls another's randomness.** City layout comes from a stream keyed to
`[version, [city, country], 'layout']` — so the layout is a property of the place, not of the whole
seed (a different message cannot move the canvas). Grain, spray and the storm phase come from
streams keyed to the full seed.

**Rain changes density, not scatter.** The `grain` and `spray` streams are sampled in a fixed order
and the renderer draws the first `N` points. A dry frame (1100 specks) is therefore a literal prefix
of a rainy frame (up to 6000): moving the rain slider adds texture instead of reshuffling it.

**Three rare traits are derived, one is stored.** `full_moon`, `local_midnight` and `thunderstorm`
are computed from `moon_phase`, `time_of_day` and `weather_code` (95–99 inclusive, including the
undefined-in-practice 98) so a record can never disagree with its own art. `first_of_utc_day` is a
server-assigned, globally unique flag — it can only be read back from `rare_flags`, never derived,
and it changes no pixels or audio.

**`tempoMultiplier` is a duration factor, not a BPM factor** (`1.30` means the base envelope runs
1.3× slower at night), and the night blend is driven by the interpolated sky brightness, so the
pitch/tempo shift follows the same keyframes as the light. At 02:00 the sky is dark enough that the
factors sit exactly on `2/3` and `1.30`; the renderer and score interpolate smoothly between.

**The renderer touches only `p.drawingContext`.** No p5 transform stack, no p5 RNG — so the draw
call log is a pure function of `(recipe, tSeconds, dims)`, which the suite hashes to prove it. The
cost is that the renderer is plain Canvas 2D wearing a p5 instance; the benefit is that a p5 API
change cannot silently move a posted moment's pixels.

**Fallbacks beat blank frames.** Non-finite weather numbers fall back to the token defaults,
an unknown season to `winter`, an empty or non-string message to no message. The one thing that
throws is an unknown generator version: rendering the wrong art on replay is worse than an error.

**Noise lives in `prng.js`.** `makeNoise2D(seed)` is seeded value noise in `[-1, 1]` for callers that
want organic drift (M2+M3). It exists so there is never a reason to reach for `p.noise()`.

## API (v1)

Every route is server-side only (Node runtime, `force-dynamic`, `Cache-Control: no-store`). Writes
go to Supabase with the service_role key; RLS stays on. Errors are always
`{ ok: false, code, error }` with a plain-language `error`.

| Route | What it does |
| --- | --- |
| `GET /api/world?city=&clock=` | World inputs for `/` + the caller's own moments. 60 loads/min per IP hash. Mints the `moment_vid` cookie on first visit. |
| `GET /api/moments?limit=24&cursor=&mine=1` | Non-hidden moments, `seq desc`. Returns `{ moments, next_cursor }`; `next_cursor` is the last `seq` of the page (pass it back as `cursor`). `mine=1` filters by the `moment_vid` cookie. |
| `POST /api/moments` | Freezes and publishes one moment. 5 posts/hour per IP hash. |
| `GET /api/moments/[id]` | `{ moment }` for one non-hidden moment, or 404 (missing, hidden, malformed id). |
| `POST /api/moments/[id]/report` | `{ reason? }`; one report per (moment, IP hash); 3 reports hide the moment. |
| `POST /api/errors` | Client replay errors → `replay_errors`; 202 `{ ok: true }`. |

`GET /api/world` → `{ world_inputs, your_moments }`:

```jsonc
{
  "world_inputs": {
    "time_of_day": 2.5, "local_time_label": "2:30 AM", "tz": "Asia/Tokyo",
    "temperature_c": 1.8, "cloud_cover_pct": 0, "rain_mm": 0, "wind_kph": 4.4,
    "wind_dir_deg": 189, "weather_code": 0,
    "city": "Tokyo", "country": "JP", "lat": 35.6762, "lon": 139.6503,
    "moon_phase": 0.6637, "season": "winter",
    "rare_flags": { "full_moon": false, "local_midnight": false, "first_of_utc_day": true, "thunderstorm": false },
    "utc_day": "2026-12-28", "generated_at": "2026-12-28T21:14:11.042Z",
    "weather_source": "live",          // live | cache | stale | fallback
    "location_source": "city_override" // city_override | geo_headers | fallback
  },
  "your_moments": [
    { "id": "…", "seq": 1, "stamp": "Moment #1, Tokyo, 2:30 AM", "thumbnail_url": "…",
      "snapshot_url": "…", "city": "Tokyo", "local_time": "2:30 AM", "flags": {}, "created_at": "…" }
  ]
}
```

`POST /api/moments` body: `{ raw_inputs, generator_version, snapshot_data_url, thumbnail_data_url }`
→ 201 `{ ok: true, id, seq, stamp, moment }` (same `moment` shape as `GET /api/moments/[id]`):

```jsonc
{ "id", "seq", "stamp", "seed", "palette_hash", "raw_inputs", "generator_version", "flags",
  "snapshot_url", "thumbnail_url", "city", "local_time", "tz", "created_at" }
```

`visitor_hash` and `ip_hash` are never returned, logged or echoed. Rejections: 400
`EMPTY | TOO_LONG | LINK_BLOCKED | SLUR_BLOCKED | UNSUPPORTED_GENERATOR_VERSION | IMAGE_MISSING |
IMAGE_INVALID | IMAGE_TOO_LARGE | INVALID_JSON | INVALID_RAW_INPUTS`; 429 `RATE_LIMITED` with
`Retry-After` (seconds); 404 `NOT_FOUND`; 500 `STORAGE_FAILED | INSERT_FAILED | QUERY_FAILED`.

`?city=` accepts the names in `CITY_OVERRIDES` (`src/lib/weather.ts`): Dania Beach, Tokyo, Reykjavik,
London, New York, San Francisco, Sydney, Buenos Aires, Cairo, Seattle, Lisbon, Melbourne.
`?clock=` is a 0..24 float that replaces the local time (for the debug slider); an out-of-range or
non-numeric value is ignored.

## API design choices and trade-offs

**The server re-derives everything it stores.** `POST /api/moments` whitelists `raw_inputs` (the ten
inputs + record fields, everything unknown dropped), clamps every number, re-derives
`local_time_label` from `time_of_day` so the stamp and the seed cannot disagree, and recomputes
`seed`, `palette_hash` and `rare_flags` with the same frozen generator the browser used. The
labelled time, the seed and the stamp are therefore always consistent, even if a client sends
garbage. Rare flags are never trusted from the client: `full_moon`, `local_midnight` and
`thunderstorm` are computed from the inputs, and `first_of_utc_day` is the one flag the server
assigns.

**`first_of_utc_day` is claimed by trying, not by checking.** The insert is attempted with the flag
`true`; if the partial unique index (`idx_moments_first_of_utc_day`) rejects it with `23505`, the
same row is retried once with `false`. The seed and palette hash do not depend on rare flags (the
engine excludes them), so only `flags` and `raw_inputs.rare_flags` differ between the two attempts
and the already-uploaded snapshot stays valid. `GET /api/world` shows a *preview* of the flag from
"is today's slot taken?" — the insert is the authority and can disagree under a race.

**Storage first, row second, cleanup on failure.** Objects are written under `<uuid>/full.png` and
`<uuid>/thumb.png` (or `.webp`) with `cacheControl: 31536000` before the row insert; an insert
failure removes both objects so a row never points at a missing file. Both data URLs are checked
for declared type, base64 charset, size cap (4 MB snapshot, 512 KB thumbnail, checked on the base64
length before decoding) and magic bytes (PNG signature / `RIFF…WEBP`) so the public bucket only
gets real PNG or WebP.

**The raw IP never leaves `src/lib/abuse.ts`.** Requests store `sha256(ip + IP_HASH_SALT)` only;
the visitor id is an anonymous first-party `moment_vid` cookie (UUID, `HttpOnly`, `SameSite=Lax`,
`Path=/`, one year, `Secure` in production) hashed the same way, and it is validated as a UUID
before use. The salt is required (`assertHashSalt`) — without it routes answer 500 rather than
store weak hashes. Locally, `next start` rewrites `x-forwarded-for` to the socket address, so local
traffic hashes to `::1`; on Vercel the platform sets the header to the real client IP. Geo headers
are only used for display/seed inputs, never for authorisation or rate limiting.

**Rate limits count then record.** Windows are rolling (`post` 5/hour, `load` 60/min, `report`
20/hour) measured from `rate_events`, and a refused request is not recorded. Count-then-insert is
not a transaction: a burst can overshoot the cap by the number of requests already in flight. On a
database error the check fails open (the page must still load) and the write that follows fails on
its own insert anyway. `rate_events` has no pruning job yet — a nightly delete of rows older than
a day is the obvious follow-up (v1.1); the index on `(ip_hash, action, created_at)` keeps the
queries cheap. `POST /api/errors` shares the `report` bucket so `replay_errors` cannot be flooded.

**Weather is cached per city, not per visitor.** One Open-Meteo call per page load, server-side
only, 2.5 s timeout, cached 10 minutes in memory keyed by `lat.toFixed(1),lon.toFixed(1)` (~11 km),
with an in-flight map so 100 concurrent visitors in the same city share one request. A failure is
remembered for 60 s so an outage does not become one timeout per visitor; the last good reading is
served as `stale`, and with nothing cached the neutral defaults (18 °C, clear, no wind) are used —
`/` never fails because a third party is slow. The numbers are frozen into `raw_inputs` at post
time; replay never re-fetches weather.

**The message filter is whole-token and low-false-positive.** Normalise (NFKD, strip accents and
zero-width chars, basic leetspeak, punctuation → separators, collapse 3+ repeats) then compare
tokens against the self-hosted 156-term list (singles + multi-word phrases). `Scunthorpe`, `class`,
`grass`, `shiitake` and the list's excluded homographs stay quiet; `n1gg3r`, `NÏGGER`, `n\u200bigger`
and `ＦＡＧＧＯＴ` do not. Intra-word separators (`f*ck`, `s h i t`) are not caught — stripping
separators would re-introduce the Scunthorpe problem; the report button + auto-hide at 3 reports is
the backstop, and the error never echoes the matched term. Links are blocked by scheme (`x://`),
`www.`, a domain.tld pattern over a TLD allowlist (includes `bit.ly`, `t.me`; two-letter TLDs that
are everyday words like `it`/`in`/`to` are left out so "end.It" is not read as a domain) and bare
IPv4. The length check is 1..140 Unicode code points after trimming and control-char stripping.

**Pagination is by `seq`, not offsets.** The board is ordered `seq desc`; `cursor` is the last `seq`
of the previous page, so new posts never shift a page and a cursor is just a number. `seq` is a
Postgres identity column, so numbers are unique and monotonic but not gap-free (deleted rows leave
gaps).

## The `/` experience — design choices and trade-offs

**Frame 0 is server-rendered and the textarea is uncontrolled.** The wordmark, `Board` link, mute
toggle, the 4:5 matte frame with the inline-SVG vinyl record (grooves, cut arcs, label stripe,
four-square catalog mark, spindle) and the native `<textarea>` are in the SSR HTML, so they exist
before p5, Tone or `/api/world` have finished anything. React never writes the textarea's `value`:
a mount effect adopts whatever was typed before hydration (message scale only — no invented key
timings), so undo history, selection and IME composition survive the reveal.

**The reveal is three timed stages, not a CSS animation.** At ready (world + first painted frame):
stage 1 puts the canvas at .45 opacity over 280 ms, stage 2 takes it to 1 while the record scales
to .87 and fades over 680 ms, stage 3 unmounts the loader, starts visual time from `t = 0` and
fades the controls in over 640 ms. The stage timers live in refs so the re-renders they trigger
cannot cancel them; `data-stage` on the frame is the single source of truth for CSS and checks.
Reduced motion skips stages 1–2, stops the record and starts the art paused at its first frame
with a `Resume motion` control (pause/resume never jump visual time).

**A snapshot is re-rendered, never read back from the live canvas.** `captureAtCurrentTime()`
takes the painted `t` (whole milliseconds, so `snapshot_t` is a 3-decimal value), then renders
`renderFrame` again into an offscreen **800x1000** canvas and encodes WebP (quality 0.94, PNG
fallback) plus a 384x480 thumbnail. The live canvas uses the same 800x1000 buffer and paints
`Math.round(tMs) / 1000`, so the device pixel ratio, the reveal CSS and the page around the frame
cannot leak into the image and a replay at `snapshot_t` is pixel-identical. 800x1000 is 4:5 and
well under the 1600 px cap; it is also the only capture size, so the nightly comparison never has
to match sizes. p5 2.x writes inline pixel sizes onto its canvas, so the frame owns the display
size with `!important` on the canvas rule.

**Typing rhythm comes only from committed text changes in the same box** (PLAN Q13). An input
event during IME composition is ignored; the event after `compositionend` is the committed change.
Clearing the draft (or leaving only whitespace) returns the rhythm to neutral; deleting counts as
a backspace for every `delete*` input type (including mobile `deleteContentBackward`); the first
change after refocusing or a whole-draft replacement starts a new capture, and the previous rhythm
stays visible until that change arrives; pauses are only measured when the next change lands.

**The clock test is a preview, never a public stamp.** `?clock=` (present, empty or invalid) opens
the range control with the captured hour or the parsed value; scrubbing rewrites only the hour,
its 24-hour label, the derived `local_midnight` flag and the recipe (plus `history.replaceState`,
other query params untouched) — no `/api/world` refetch, no focus shift. `24.0` reads
`24:00 local` and renders hour 0. Posting is unavailable while the preview is on and the draft
survives both entry and exit.

**The score is a fixed graph whose levers all come from `recipe.audio`.** Detuned drone (three
oscillators ±cents) through a slow `Tone.AutoFilter` lowpass; four pad layers × three voices
(root/tritone-ish/top spread by `chordWidth`, layer count from `padLayers`) through a lowpass and
two breathing gains; pink noise through three bandpass formants for the choir; one `Tone.Reverb`
whose impulse response is generated locally (decay from `reverbDecaySec`, wet from `reverbWet`);
full-moon shimmer, local-midnight deep fifth and the thunderstorm rumble (sine-squared swell per
8 s cycle) as enable-ramped accents. Night moves every pitch toward `2/3` and slows the swell pace
toward `1.3×` via `nightPitchMultiplier` / `tempoMultiplier`; the typing pulse LFO
(`pulseBpm / 60`, ±1.2 dB on the pad bus) deliberately carries no night multiplier.

- **Tone.js semantics that shaped the graph:** connecting a signal *into* a Tone Param makes it a
  pass-through (Tone zeroes its intrinsic value and marks Signals `overridden`, and ramping an
  overridden Signal throws `Value must be within [0, 0]`). Every LFO therefore carries the
  absolute gain range (e.g. 0.852..1.148 for ±1.2 dB), nothing writes to a modulated `.gain`, and
  the drone cutoff is an `AutoFilter` rather than an LFO wired into a `Filter.frequency`.
- **Live updates never click:** continuous parameters slew over 160 ms; `Tone.Reverb` regenerates
  its impulse response whenever `decay` changes, so the new tail is rendered 400 ms after typing
  settles (and only when the value moved by ≥ 0.3 s).
- **No "enable sound" dialog:** passive `pointerdown` + `keydown` listeners (installed with the
  shell, not with visual readiness) call `Tone.start()` inside the first trusted gesture — typing
  in the message box counts. The listeners stay bound until a start succeeds, so a blocked or
  late start retries on the next gesture. Mute ramps the master gain out/in over 160 ms, persists
  as `moment_muted` in localStorage, and keeps the graph running so unmute is instant; the unmute
  click itself is the gesture that starts a still-idle graph. Audio failure never blocks the art.
- **Diagnostics:** `window.__MOMENT_DEBUG__` carries `{ seed, paletteHash, generatorVersion,
  tSeconds }` from the canvas, and `window.__MOMENT_AUDIO__` exposes the controller's state plus
  `getLevel()` (RMS of the last 256 post-limiter samples), which is how the headless checks prove
  the score is audible and mute silences it.

**Zero third-party requests, including the one p5 makes on its own.** p5 2.x's i18n bootstrap
fetches `./<navigator.language>.json` and then a translation JSON from its jsDelivr path at bundle
evaluation. `src/lib/vendor-client.ts` seeds `localStorage["<language>-<p5 version>"]` with `{}`
right before injecting `/vendor/p5.min.js`, which makes p5 take its built-in English messages and
skip both fetches; `tests/ui.test.mjs` pins that key to `docs/vendor-pins.json` and the browser
check asserts every non-Storage request stays on our origin. `prefetch={false}` on the `/m/[id]`
links is deliberate: that route is `force-dynamic` and reads the record store, so a prefetch would
be an extra database read for every card on `/board` and every thumbnail in `Your moments`. The one
console *message* left is Tone's own notice that its `AudioContext` was created before a gesture.

## Board, single moment and replay — design choices and trade-offs

**Replay reads only the frozen record.** `ReplayPlayer` takes the posted `moment` and calls
`getGenerator(moment.generator_version).buildRecipe(moment.raw_inputs)`. It never asks for weather,
geo headers or the clock, so a moment replayed in another city, season or year renders and sounds
exactly as it did when it was posted — and a stored moment keeps rendering with the generator that
made it even after a newer version ships.

**The stored image is always on screen; the live canvas is an overlay.** The `<img>` is the default
view on `/board` and `/m/[id]`, and the live canvas mounts on top of it. A failure of any kind —
unknown generator version, seed/palette mismatch, a rejected gate, a thrown error inside p5, a
render error caught by the React error boundary — simply unmounts the canvas, so the saved image
is still there without a size change: no blank frame, no crash, no swapped-in other moment.

**Live replay is gated on the saved snapshot, not on trust.** Before the canvas may appear,
`src/lib/snapshot-gate.ts` renders the stored frame offscreen at `raw_inputs.snapshot_t` (800x1000,
the snapshot size), loads the saved snapshot in the browser (the public `snapshots` bucket answers
`access-control-allow-origin: *`), draws it into the same size buffer and compares RGB channels.
More than **2%** mean absolute difference — or a seed/palette hash that disagrees with the record —
refuses the replay, keeps the snapshot, shows `Live replay unavailable. Showing the saved
snapshot.` and posts `{ moment_id, generator_version, browser, error_text }` to `POST /api/errors`
(202). The stored copy is lossy WebP (quality 0.94), so the measured difference is small but never
zero: **0.27%**, twelve times under the gate.

**The audio starts from the tap itself.** The tap on `Play` is the autoplay gesture: once the gate
passes, the score controller is built, fed the stored recipe and started, then the canvas begins
advancing from `snapshot_t` so the live replay visibly continues the frame the snapshot froze. Tone
is warmed on mount (`VendorScripts`), so the bundle is in memory before the tap; the reuse of the
`/` controller keeps every lever identical (mute preference, 160 ms slews, reverb tail from the
stored recipe). One controller exists at a time: a second tap on the board stops the first player,
playing pauses when the report dialog opens, when the card scrolls fully out of view and when the
page is left. A refused autoplay never kills the art — the banner offers `Try sound again`.

**Two QA hooks, both query-string only.** `?verifySnapshot=1` paints the stored frame immediately,
builds no audio and publishes `window.__MOMENT_REPLAY_READY__ = { id, seed, paletteHash, snapshot_t,
mode }` so the E2E suite and the nightly job can diff the canvas against the saved image;
`?forceReplayError=1` runs the failure path on load so the fallback notice, the kept snapshot and
the 202 error report are covered by a real test instead of a mock. Neither changes a posted record.

**The board keeps one live graph and shows no autoplay.** `GET /api/moments` pages 24 newest-first;
`Load more` appends while `next_cursor` is present. Tapping a thumbnail turns that card into the
live player (the thumbnail is a native button with a `Play` / `Stop replay` caption, accessible name
`Play {stamp}` / `Stop replay of {stamp}`), reports nothing, and never navigates — `View moment`
stays a sibling link. Cards that fail their report keep their slot; the report flow itself is the
native `<dialog>` from the design spec (focus on `Cancel`, Escape closes while idle, dismissal
blocked for the 10 s a send may take, and no confirmation until the server answers — the trigger
becomes `Reported`, or `Hidden after review` when 3 reports auto-hide the moment and the caller
drops the card or swaps the detail page to its unavailable state).

**`/m/[id]` computes the summary on the server, from the record.** The page reads the row, returns
`notFound()` for a malformed id, a missing row or a hidden one, and builds the ten explanation rows
with `getGenerator(moment.generator_version).buildRecipe(moment.raw_inputs)` *on the server* — so
the explanation survives even when the live replay cannot start, and never depends on the viewer's
clock, weather or location. The client only renders it.

**The E2E suite runs against the built app and its own storage side effects.** `npm run verify` is
`test:unit && build && test:e2e`; Playwright boots `next start` on :3100 and runs ten serial tests
in each of two projects (desktop 1280x800, mobile 390x844), so every assertion is made twice. It
records every request and fails on any host other than our origin and the snapshot bucket (the CDN
list is named explicitly), fails on console/page errors, and fails on a 4xx/5xx it did not
provoke. It measures the things a screenshot cannot: the world-vs-world canvas difference (36%),
the message-edit repaint, and the replay-vs-snapshot pixel difference (0.27%). `workers: 1` is not
a speed compromise — the suite posts to one Supabase project and one per-IP budget.

## Not in this milestone

- The nightly replay job, the load test and the Vercel deploy — M5.
- Presence, per-city reverb, pointer motion, hesitation, repeat-visit tracking, browser language,
  theme, the WebGL shader layer, the video clip and accounts — the v1.1 cut list.
- Rate-event pruning (rows stay until a nightly delete exists).

## Third-party

- **p5.js 2.4.0** — LGPL-2.1. Unmodified bundle in `public/vendor/p5.min.js`, licence text in
  `public/vendor/p5.LICENSE.txt`.
- **Tone.js 15.1.22** — MIT (© 2014-2020 Yotam Mann). Unmodified bundle in `public/vendor/Tone.js`,
  licence text in `public/vendor/Tone.LICENSE.md`.
- **Weather data** — by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0); the attribution link
  belongs next to any displayed weather value.
- **Message filter list** (`src/lib/slur-list.json`) includes terms derived from
  [dsojevic/profanity-list](https://github.com/dsojevic/profanity-list) (MIT, © 2021 David Sojevic)
  and the [LDNOOBW list](https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words)
  (CC BY 4.0, © 2012-2020 Shutterstock, Inc.). Changes: subset to severe slurs and extreme
  profanity, added inflection variants, excluded ambiguous homographs. See
  [`docs/research-pins.md`](./docs/research-pins.md) §4.
