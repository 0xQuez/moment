# Moment

A website that gives every visitor a one-of-a-kind visual and sound experience, generated from
who they are, where they are, and what is happening around them right now. The brief is
[`SPEC.md`](./SPEC.md); the locked decisions are [`PLAN.md`](./PLAN.md); the rules for changing
this repo are [`AGENTS.md`](./AGENTS.md).

Status: **v1 shipped — live at <https://moment.quez.tech>** (Vercel project `moment`, team
`0xquezs-projects`; production builds from `main`; TLS 1.3 on the wildcard `*.quez.tech`
certificate). `src/engine/` is frozen at generator `v1.0.0` and covered by the determinism suite —
`docs/gen-v1-freeze.sha256` is the lock, not a promise; the `/api/*` routes, Open-Meteo weather,
geo resolution, Supabase persistence + Storage uploads and the abuse/privacy controls are in; `/`
runs the frame-zero vinyl loader, the p5 artwork, the synthesized Tone.js score, the inline ten-row
editor, the `?clock=` test, posting/freeze/ownership stamp and the revisit strip; `/board` and
`/m/[id]` replay posted moments live from their frozen records with a snapshot compatibility gate,
a bulletproof fallback to the saved image and client error reporting; `npm run verify` runs the
unit + determinism suites, the production build and a Desktop + Mobile Playwright suite against the
built server. The reliability evidence — nightly GitHub Actions + Playwright replay check, measured
100-concurrent-visitor load numbers, the real `429` from the 60/min per-IP limit, the Supabase
free-tier ceiling — is in [Live deployment and reliability](#live-deployment-and-reliability).

## What is here

| Path | What it is |
| --- | --- |
| `src/engine/prng.js` | Pure JS SHA-256, `hashString()`, sfc32 `createPrng()`, seeded `makeNoise2D()`. |
| `src/engine/astro.js` | Moon phase from a UTC ISO string, season from month+latitude, local-midnight test. |
| `src/engine/gen-v1.js` | `deriveSeed`, `buildRecipe`, `renderFrame` and the ten-input maths. **Frozen after the first post.** |
| `src/engine/gen-v1.1.js` | Generator v1.1.0: keeps the v1.0.0 visuals, the `renderFrame` renderer and the v1.0.0 visual seed (`deriveSeed` is v1's). Device type feeds only a separate sound seed (`deriveSoundSeed`, score identity) and the vinyl-bar `sound`, plus the `soundExplanation` row and 11 explanation rows. |
| `src/engine/lanes.js` | The six sound lanes, the eleven input weights, and `selectSoundLane()` — the pure, hashed, weighted lane pick with per-input contributions. |
| `src/engine/sound-v2.js` | `buildSound()`: lane + seed → every number the vinyl-bar score plays; the dwell drum gate (`dwellGate`, `isDwellReached`). |
| `src/engine/tokens-v1.js` | Frozen copy of the design tokens the engine consumes (generated; see below). |
| `src/engine/registry.js` | `getGenerator(version)` → the module that renders that version (`v1.0.0`, `v1.1.0`). |
| `src/lib/abuse.ts` | IP/visitor hashing, `moment_vid` cookie, message filter (length, links, slurs), rolling-window rate limits. |
| `src/lib/weather.ts` | Open-Meteo client (2.5 s timeout, 10 min TTL cache, in-flight de-dupe, stale/fallback) + `?city=` table. |
| `src/lib/geo.ts` | `?city=` override → Vercel geo headers → Dania Beach fallback. |
| `src/lib/device.ts` | `detectDeviceType()` → `mobile` \| `tablet` \| `desktop` (the eleventh v1.1.0 input). |
| `src/lib/moment-record.ts` | Sanitises `raw_inputs`, re-derives seed / palette hash / rare traits, public DTOs, stamp URLs. |
| `src/lib/images.ts` | Snapshot + thumbnail data-URL validation (PNG/WebP magic bytes, size caps). |
| `src/lib/clock.ts` | Timezone wall clock, 12-hour labels, `Moment #1,284, Dania Beach, 2:36 AM`. |
| `src/lib/supabase-server.ts` | Server-only service_role Supabase client (never imported by client components). |
| `src/lib/rhythm.ts` | Typing-rhythm capture for the message box: last 140 intervals, backspaces, trimmed code points, restart rules, `RhythmRecorder`. |
| `src/lib/snapshot.ts` | 4:5 snapshot (800x1000) + thumbnail (384x480) data-URL capture from the pure renderer, `snapshot_t` to 3 decimals. |
| `src/lib/snapshot-gate.ts` | The replay compatibility gate: `SNAPSHOT_DIFF_THRESHOLD` (0.02), `meanAbsDiffNormalized()`, `compareWithStoredSnapshot()` (rendered frame vs the saved snapshot). |
| `src/lib/use-muted.ts` | `useMutedPreference()` hook shared by `/board` and `/m/[id]` (same `moment_muted` key `/` uses). |
| `src/lib/vendor-client.ts` | Local `/vendor/*` script loader (one shared promise per bundle); no storage priming, no remote request. |
| `src/lib/first-gesture.js` | The inline pre-hydration bootstrap for `/`: `installFirstGesture()` (also serialized into the SSR HTML by `firstGestureBootstrapScript()`) records the first trusted gesture and creates + resumes an AudioContext inside it, so a key typed on the visible textarea before the client chunks land still starts the score. |
| `src/lib/trusted-input.ts` | `isTrustedInput(event)`: the predicate the React controls share — the mute toggles on `/`, `/board` and `/m/[id]`, the replay play/stop art, `Play live replay`, `Try replay again` and `Try sound again`. A React synthetic event (through `nativeEvent`) or a native DOM event counts only when the browser's own `isTrusted` is true, so a script-dispatched click never flips a control or starts the score. The inline pre-hydration bootstrap (`src/lib/first-gesture.js`) and the two plain-JS document listeners (`src/audio/vinyl-bar.js`, `src/audio/cathedral.js`) make the same `event.isTrusted === true` check themselves; they do not call this helper. |
| `src/lib/moderation-text.ts` | `redactIpAddresses()` + `sanitizeReportReason()`: free-text moderation/telemetry fields never keep an IP literal. |
| `src/lib/generation-inputs.ts` | Version-controlled fields of a new record (`device_type`, the server-config `dwell_threshold_sec`, `dwell_sec`). |
| `src/lib/prefs.ts` | `moment_muted` localStorage preference. |
| `src/lib/types.ts` | Client-side types (type-only module, never emits runtime code). |
| `src/audio/cathedral.js` | The v1.0.0 score: detuned drone, pad layers, choir formants, `Tone.Reverb`, pulse + swell LFOs, three rare accents; gesture unlock, mute, live `updateRecipe`, `dispose`. **Superseded 2026-12-29 — kept so the three v1.0.0 moments replay unchanged.** |
| `src/audio/vinyl-bar.js` | The v1.1.0 score (sound v2): FM electric-piano chords (maj7/m9/add9) through a `Tone.AutoFilter` wah, saw bass, kick/snare/hat behind the dwell drum gate, pink-noise hiss + crackle pops, wow/flutter `Vibrato` stages, short `Tone.Reverb` (decay from the recipe), rare accents (with the storm swell on the canvas's own `t`); gesture unlock with remembered intent (`notifyToneReady`), adoption of a pre-hydration gesture and the context it unlocked (`getActivation`), `holdSilent` for the replay gate, mute, live `updateRecipe`, `setDrumsOn` / `freezeDrums`, `dispose`. The controller itself is never published to the page: see `src/audio/diagnostics.js`. |
| `src/audio/diagnostics.js` | The read-only browser diagnostics handle: `createAudioDiagnostics()` → a frozen object of the observational getters a controller implements (`getState`, `getLevel`, and per score `getLane`, `getDrumsOn`, `hasPendingIntent`, `getRumbleLevel`, `getActivation`), `publishAudioDiagnostics()` installs it at `window.__MOMENT_AUDIO__` and returns an identity-checked release. No mutator (`startFromGesture`, `holdSilent`, `setMuted`, `updateRecipe`, `dispose`, …) is ever on it. |
| `src/components/` | `VendorScripts`, `VinylLoader` (+ `VinylRecord`), `MomentCanvas`, `AudioToggle`, `ClockSlider`, `ExplanationEditor`, `OwnershipStamp`, `RareBadges`, `YourMomentsStrip`, `ReplayPlayer` (+ its error boundary), `ReportButton`, `SiteHeader`, `MomentDetail`, `MomentLoadError`. |
| `src/app/page.tsx` | The `/` experience: frame-0 layout, reveal, editor, clock test, posting/freeze/stamp, revisit strip. |
| `src/app/board/page.tsx` | `/board`: 24-per-page gallery from `/api/moments`, `Load more`, one live player at a time, Report. |
| `src/app/m/[id]/page.tsx` | `/m/[id]`: the frozen record read server-side (`notFound()` when missing/hidden), the ten stored explanation rows computed with the moment's own generator version. |
| `src/app/not-found.tsx` | 404: `This moment isn’t available.` + `Back to board`. |
| `src/app/globals.css` | Base styles; token values mirror `docs/design-tokens.json` (asserted by `tests/ui.test.mjs`). |
| `src/app/api/*` | `world`, `moments` (GET/POST), `moments/[id]`, `moments/[id]/report`, `errors`. |
| `public/vendor/` | Pinned `p5.min.js` (upstream 2.4.0 + the documented i18n patch in `vendor-patches/`) and byte-identical `Tone.js`, plus their licence files. |
| `vendor-patches/` | Exact old/new patches applied to vendored bundles by `sync-vendor` (one: disable p5's runtime translation fetch). |
| `scripts/sync-vendor.mjs` | Copies the bundles out of `node_modules`, applies pinned patches, asserts SHA-256 (upstream and vendored), writes `docs/vendor-pins.json`. |
| `scripts/e2e-backend.mjs` | A disposable backend for the E2E write tests: fresh PostgreSQL cluster (`initdb`), the project's migrations, PostgREST, a storage edge, `/__e2e/{health,pause,resume}`. |
| `scripts/e2e-isolated.mjs` | Boots the disposable backend, exports `E2E_BACKEND=disposable` + `SUPABASE_*`, runs a command (`npm run verify` by default), tears it down. |
| `scripts/legacy-live-check.mjs` | Read-only exact-ID check of the live v1.0.0 records against the pinned fixtures (manual; no writes). |
| `scripts/sync-engine-tokens.mjs` | Regenerates `src/engine/tokens-v1.js` from `docs/design-tokens.json`. |
| `scripts/nightly-replay-check.mjs` | The nightly job: replays the 10 newest live moments in headless Chromium and diffs each canvas against its saved snapshot (`< 2%` + palette hash). |
| `scripts/load-test.mjs` | The 100-concurrent-visitor load test: page + vendor assets + `/board`, 10 real browser first frames, 45 concurrent `/api/world` calls, then the `429` proof. |
| `.github/workflows/nightly-replay.yml` | Nightly `0 6 * * *` + `workflow_dispatch` on `ubuntu-latest`, Node 22, Playwright Chromium, the replay check against `https://moment.quez.tech`. |
| `docs/gen-v1-freeze.sha256` | The frozen bytes of the v1.0.0 render path; `tests/determinism.test.mjs` re-hashes it on every run. |
| `.vercelignore` | Keeps `.env.local`, test output and `.next` out of a deployment upload. |
| `tests/determinism.test.mjs` | Purity, golden hash vectors, ten-input sensitivity, rare traits, day/night, renderer, pins. |
| `tests/abuse.test.mjs` | Hashing, cookies, message filter, rate limits, clock/stamp, weather cache/fallback, image validation. |
| `tests/rhythm.test.mjs` | Typing-rhythm rules (intervals, 140 cap, backspaces, clear/replace/refocus, pauses) and the hand-off into `buildRecipe`. |
| `tests/snapshot-gate.test.mjs` | The 2% threshold and the exact mean-absolute-difference arithmetic the browser gate runs. |
| `tests/sound.test.mjs` | Sound v2: lane roster, eight pinned lane hash vectors, device-only and city-only flips, the every-input-flips sweep, contribution arithmetic, audio parameter snapshot hashes, the dwell gate, the v1.1.0 recipe vs v1.0.0 (visual seed identical, device only in the sound seed), night pitch/tempo + midnight fifth + wording, the vinyl-bar module and controller (activation intent, rejected/stalled deferred unlock, dispose, drum-gate freeze, output hold, reverb decay from the recipe, storm swell on the visual clock), script-dispatched input ignored by both controllers before and after Tone, and the read-only diagnostics facade (getter-only surface, no mutator, identity-checked release). |
| `tests/ui.test.mjs` | Snapshot geometry + `snapshot_t` rounding, CSS-vs-design-token sync, the patched p5 pin (upstream bytes + patch = vendored bytes, no remote translation fetch), audio module import-safety, the read-only publication guard (only `src/audio/diagnostics.js` names `__MOMENT_AUDIO__`, both publication sites go through `publishAudioDiagnostics`). |
| `tests/contracts.test.mjs` | Create-version gate, server-config dwell threshold, pinned v1.0.0 replay identity + snapshot checksums, report-reason redaction. |
| `tests/fixtures/legacy-v1/` | The three pinned v1.0.0 records (seq 33, 35, 40) with their snapshot + thumbnail bytes and checksums, pulled read-only from the live public API. |
| `tests/e2e/smoke.spec.ts` | The Desktop + Mobile Playwright suite (10 tests per project): `/` first paint, two worlds, message edit + sound row, posting, `?verifySnapshot=1` pixel diff, `?forceReplayError=1`, revisit strip, live replay, report dialog, board playback. |
| `tests/e2e/audio-v2.spec.ts` | The sound-v2 audio regressions per project: first trusted key/touch while Tone loads (QA-01), posted confirmation staying at the stored drum gate past 20 s (QA-02), the late-201 race, the failed-save draft clock (desktop only, one 20 s wait), stored replay and the replay-tap activation/cancel flow. Tracks its posted moments in the run ledger and resets only the run's own posting budget. |
| `tests/e2e/legacy-v1.spec.ts` | The v1.0.0 compatibility gate on the pinned fixtures, by exact id (never skipped): stored seed + palette hash, snapshot match inside 2%, ten v1.0.0 rows with no sound row, cathedral score on tap. |
| `tests/e2e/audio-diagnostics.spec.ts` | The read-only `window.__MOMENT_AUDIO__` handle on the production build: `/` before and after Tone lands and after a trusted gesture, primed and retried replay on a pinned v1.0.0 record — exact getter list (`getState`, `getLevel`, …), no mutator (`startFromGesture`, `holdSilent`, `setMuted`, `updateRecipe`, `dispose`), frozen, zero RMS while gated, handle released on stop. |
| `tests/e2e/audio-v2-trusted-gate.spec.ts` | The trusted-input gate on its own: script-dispatched keydown/pointerdown stay idle / no pending / zero RMS before and after Tone in permissive Chromium (no `page.evaluate` before the event, which would grant activation), a trusted click control, and one trusted pre-hydration key/tap on Chromium desktop, Chromium Pixel 7 touch and WebKit iPhone 13 touch. |
| `tests/e2e/vendor.spec.ts` | `/` first paint, reveal and zero external/CDN requests with browser storage unavailable (access throws, and writes rejected). |
| `tests/e2e/moderation.spec.ts` | Against the real API + isolated backend: report/no-count/duplicate/third-hides, concurrent reports, concurrent post burst vs the quota, window ageing, limiter outage fail-closed vs page-load fail-open, telemetry redaction, create-version + server dwell threshold. |
| `tests/e2e/{db,run-context,helpers}.ts`, `global-{setup,teardown}.ts` | Disposable-backend gate, per-run ledger of exact ids/keys/hashes, sentinel seed + survival proof, probes, canvas sampling, pixel diff. |
| `playwright.config.ts` | Two projects (1280x800, 390x844), `next start` on :3100 (`E2E_PORT` overrides), workers 1, disposable-backend gate + per-run `IP_HASH_SALT`. |
| `docs/design-spec.md` | The visual/UI spec the engine implements (sections 2, 3, 5). |
| `docs/research-pins.md` | Library pins, Open-Meteo contract, Vercel geo headers, slur filter. |

## Commands

```bash
npm install              # exact pins only (no ^ or ~ anywhere in package.json)
npm run sync-vendor      # re-copy p5/Tone from node_modules, verify sha256, rewrite docs/vendor-pins.json
npm run test:determinism # the engine suite: purity + golden hashes + sensitivity + renderer
npm run test:unit        # every tests/*.test.mjs
npm run build            # next build (turbopack + TypeScript)
npm run test:e2e         # Playwright desktop (1280x800) + mobile (390x844) — needs E2E_BACKEND=disposable
npm run verify           # test:unit && build && test:e2e — the gate for any change
npm run verify:isolated  # the same gate against a fresh local disposable backend (see below)
npm run dev              # dev server on :3000

node scripts/e2e-isolated.mjs -- npm run verify   # explicit form of verify:isolated
node scripts/legacy-live-check.mjs                 # read-only exact-ID check of the live v1.0.0 records
node scripts/nightly-replay-check.mjs   # replay the 10 newest live moments (TARGET_URL overrides the target)
node scripts/load-test.mjs              # 100 concurrent visitors + first frames + the 60/min limit proof
```

### Isolated verification (the E2E write tests never touch the shared project)

`npm run test:e2e` boots the production build itself (`next start` on **:3100**, so a dev server
left on :3000 can never be tested by accident), needs `.env.local` (Supabase + `IP_HASH_SALT`) and
Playwright browsers (`npx playwright install chromium webkit` once per machine; on Linux use
`npx playwright install --with-deps chromium webkit`). **WebKit is mandatory**: the trusted-audio
gate in `tests/e2e/audio-v2-trusted-gate.spec.ts` launches an iPhone 13 WebKit emulation, and a
Chromium-only install fails that test (`Executable doesn't exist …/webkit-…`). It **posts moments, files
reports and errors, uploads Storage objects and records rate events**, so it refuses to run unless
the environment explicitly names a disposable backend:

```bash
npm run verify:isolated
# = node scripts/e2e-isolated.mjs -- npm run verify
#   boots a throwaway backend (fresh PostgreSQL cluster via initdb/pg_ctl, the project's
#   supabase/migrations/*.sql, PostgREST, a storage edge + /__e2e pause switch),
#   exports E2E_BACKEND=disposable + SUPABASE_URL/SUPABASE_ANON_KEY/SUPABASE_SERVICE_ROLE_KEY,
#   runs `npm run verify` with them, and deletes the cluster afterwards.
```

The isolated command needs no shared `.env.local`: it supplies its own disposable `SUPABASE_*`
values and `IP_HASH_SALT`. It needs the same `chromium` + `webkit` Playwright install. Run it
serially per checkout — two concurrent runs of the same checkout share `test-results/e2e` and can
collide.

The gate (`assertDisposableBackend` in `tests/e2e/db.ts`, checked by `playwright.config.ts`)
refuses to run when `E2E_BACKEND` is not `disposable`, when `SUPABASE_*` is missing from the
environment, or when the target is the shared project in `.env.local`. Requirements for the local
backend: `initdb`, `pg_ctl`, `psql` (PostgreSQL 14+) and `postgrest` on `PATH` (or
`E2E_PG_BIN` / `E2E_POSTGREST_BIN`).

Inside that backend the rules are strict: global setup **refuses a non-empty backend**, seeds the
three pinned v1.0.0 records (seq 33/35/40, from `tests/fixtures/legacy-v1`) and an unrelated
sentinel set (a moment whose message deliberately begins `e2e-smoke`, its Storage objects, a
report, a replay error and a rate event in another bucket); the app runs with a per-run
`IP_HASH_SALT`; every row/object the run creates is recorded by exact id/key/ip-hash in a per-run
ledger; teardown deletes **exactly** those, asserts the sentinels survived, asserts nothing else
was left behind, then removes the sentinels by their exact ids. There are no whole-table deletes
and no prefix/marker scans — the old `clearRateEvents()` / marker cleanup is gone. The
compatibility gate never skips: a missing pinned record fails the test.

`npm run test:determinism` prints the golden `seed` and `paletteHash` for the three fixtures in
`tests/fixtures.mjs` on every run.

## Live deployment and reliability

### The live site

| | |
| --- | --- |
| URL | <https://moment.quez.tech> — `HTTP/2 200`, TLS 1.3, `*.quez.tech` certificate (Let's Encrypt) |
| Hosting | Vercel project `0xquezs-projects/moment`, Git-connected to `github.com/0xQuez/moment`, so a push to `main` builds production |
| Production env | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `IP_HASH_SALT`, `NEXT_PUBLIC_SITE_URL=https://moment.quez.tech` — set on the project, never in the repo |
| Domain | `moment.quez.tech` attached to the project; no DNS record was needed because `*.quez.tech` already answers as a Vercel alias (`vercel domains verify` reports `domainOwnership: current-scope`) |
| Runtime | Node 22 locally (`engines: ">=22.0.0"`); the Vercel project's Node runtime builds the deployment |

The five Production variables are the only place the secrets exist in the deployed system. They were
added by piping the value from `.env.local` on **stdin** — `vercel env add` reads stdin, and
`--value` would have put the secret in argv where `ps` can see it:

```bash
vercel link --yes --scope 0xquezs-projects --project moment   # creates the project + connects the repo
while IFS='=' read -r key value; do
  case "$key" in
    SUPABASE_URL|SUPABASE_ANON_KEY|SUPABASE_SERVICE_ROLE_KEY|IP_HASH_SALT)
      printf '%s' "$value" | vercel env add "$key" production --force ;;
  esac
done < .env.local
printf '%s\n' 'https://moment.quez.tech' | vercel env add NEXT_PUBLIC_SITE_URL production --force --type config
vercel deploy --prod --yes --scope 0xquezs-projects
vercel domains add moment.quez.tech moment --scope 0xquezs-projects
curl -sI https://moment.quez.tech | head -1                  # HTTP/2 200
```

`.vercelignore` keeps `.env.local` (which also carries the CLI's `VERCEL_OIDC_TOKEN`), `.next` and
the test output out of a deployment upload — the deployed build reads the project's env vars, never
a local file. `vercel link` added `.vercel` and `.env*` to `.gitignore`; `!.env.example` keeps the
example file visible.

### The freeze lock: `docs/gen-v1-freeze.sha256`

`gen-v1.js` freezes the moment the first moment is posted — every record carries
`generator_version: "v1.0.0"` and is replayed by those exact bytes. A comment in `AGENTS.md` is not
a lock, so the bytes live in [`docs/gen-v1-freeze.sha256`](./docs/gen-v1-freeze.sha256) and
`tests/determinism.test.mjs` hashes them on every run. Four files are frozen, because the render
path is `gen-v1.js` plus the three modules it imports: `gen-v1.js`, `prng.js`, `astro.js` and
`tokens-v1.js` (a change to `isFullMoon` or to a keyframe table repaints posted art just as surely
as a change to `renderFrame`).

```
8394ed52…b2576c  src/engine/gen-v1.js
4546f293…73f59   src/engine/prng.js
a3dfa6f9…7354e   src/engine/astro.js
8e4748db…aef6e   src/engine/tokens-v1.js
```

Verified both ways: the check passes on the current tree, and appending a single comment line to
`gen-v1.js` fails it —

```
$ node --test tests/determinism.test.mjs      # after appending one comment line to gen-v1.js
not ok 32 - freeze: the v1.0.0 engine files still hash to docs/gen-v1-freeze.sha256
    src/engine/gen-v1.js changed after the v1.0.0 freeze. Posted moments replay with these bytes, so a fix ships as a new patch file (src/engine/gen-v1.0.1.js registered in registry.js); do not edit docs/gen-v1-freeze.sha256
```

A fix therefore ships as a **new** file, and this manifest is never edited:

1. copy `gen-v1.js` to `gen-v1.0.1.js`, set `GENERATOR_VERSION = 'v1.0.1'` inside it, change the fix;
2. generate `src/engine/tokens-v1.0.1.js` if the patch needs different token numbers;
3. register `'v1.0.1': genV1_0_1` in `src/engine/registry.js` (the `'v1.0.0'` entry never moves, and
   `LATEST_GENERATOR_VERSION` moves only when the patch is the version new posts get);
4. old moments keep `v1.0.0` and keep rendering with the frozen module; new posts get `v1.0.1`.

`shasum -a 256 -c docs/gen-v1-freeze.sha256` (or `sha256sum -c` on Linux) checks the same thing by
hand. Two live moments (`Moment #33, Cape Coral, 5:52 PM` and `Moment #35, Tokyo, 7:52 AM`) were
posted on the live site before the manifest was committed, so the lock is anchored to real records.

**v1.1.0 is a new version, not a patch.** The 2026-12-29 sound revision added `gen-v1.1.js`, which
*imports* `gen-v1.js` (the picture, the v1.0.0 seed and the v1.0.0 palette hash are literally its
output) instead of copying or editing it — so `gen-v1-freeze.sha256` still hashes the same bytes, the
`'v1.0.0'` registry entry still points at `gen-v1.js`, and `LATEST_GENERATOR_VERSION` moved to
`v1.1.0` for new posts.

### Migrations

`supabase/migrations/0001_init.sql` created the tables, RLS and the `snapshots` bucket.
`supabase/migrations/0002_atomic_rate_and_report.sql` is additive: it defines the two `service_role`
functions the API now calls — `check_rate_limit()` (atomic count + record under a per-bucket
advisory lock) and `report_moment()` (report + count + auto-hide in one transaction). **The
production project needs this migration applied before a build that calls those functions is
deployed**; the E2E disposable backend applies every file in `supabase/migrations/` in order, so
the suite always runs against the migrated schema. No table, column, index or row is changed by
0002.

### The nightly replay check

`scripts/nightly-replay-check.mjs` runs the promise the site makes about posted moments: a moment
frozen months ago still renders, from its stored record alone, to the same palette and the same
pixels as the snapshot the visitor was shown.

```bash
TARGET_URL=https://moment.quez.tech node scripts/nightly-replay-check.mjs   # exit 0 = every sampled moment passed
```

For up to 10 moments from `GET /api/moments?limit=10` it opens `/m/{id}?verifySnapshot=1` in
headless Chromium, waits for `window.__MOMENT_REPLAY_READY__`, captures the 800x1000 canvas as a PNG
buffer, downloads `moment.snapshot_url`, and checks `replay.paletteHash === moment.palette_hash`
plus the mean absolute RGB difference over all 800x1000 pixels (`< 2.0%`), the seed and `snapshot_t`
in the page's ready object, and that the stored image is the same 800x1000. The pixel arithmetic
runs in the browser because that is where the pixels already are (Node has no image decoder); the
formula is the one in `src/lib/snapshot-gate.ts`. It exits `1` on any failed moment **or on an empty
sample** — a site with zero posted moments is not a passing replay check.

```
Nightly replay check — https://moment.quez.tech
Sampled 2 posted moments from GET /api/moments?limit=10
Gate: replay.paletteHash === moment.palette_hash AND meanAbsPixelDiffPct < 2.0% (all 800x1000 pixels)
----------------------------------------------------------------------------------------------------------------------------
  #    seq  moment                              gen      palette      diff %    canvas PNG     saved img  frame       result
----------------------------------------------------------------------------------------------------------------------------
  1     35  Moment #35, Tokyo, 7:52 AM          v1.0.0   match         0.270      247.6 KB       16.1 KB  800x1000    PASS
  2     33  Moment #33, Cape Coral, 5:52 PM     v1.0.0   match         0.301      245.0 KB       18.2 KB  800x1000    PASS
----------------------------------------------------------------------------------------------------------------------------
  worst mean absolute pixel diff 0.301% — mean 0.285% (gate 2.0%)
Summary: 2/2 passed, 0 failed
```

The 0.27–0.30% floor is the lossy WebP the snapshot is stored as (quality 0.94) — the same number
the browser gate measures, seven times under the 2% pass mark, while two different worlds differ by
36%. The same output came back from the GitHub runner
([run 52403150611](https://github.com/0xQuez/moment/actions/runs/52403150611),
[52404298404](https://github.com/0xQuez/moment/actions/runs/52404298404) — both green, the second on
`actions/checkout@v7` + `actions/setup-node@v7`).

`.github/workflows/nightly-replay.yml` runs it on `schedule: [{ cron: '0 6 * * *' }]` (06:00 UTC) and
on `workflow_dispatch`, on `ubuntu-latest` with Node 22: `npm ci`, `npx playwright install --with-deps
chromium`, then the script against `https://moment.quez.tech`. Three things worth knowing: GitHub
only reads `schedule`/`workflow_dispatch` from the **default branch** (`gh workflow run
nightly-replay.yml` answers `404 workflow … not found on the default branch` until the workflow file
is on `main`), a scheduled workflow is disabled after 60 days without repo activity, and Vercel cron
cannot host Chromium — which is why this is GitHub Actions and not a Vercel cron job.

### The 100-concurrent-visitor load test

```bash
node scripts/load-test.mjs          # TARGET_URL overrides the target; exits 1 on any failed gate
```

There is no rate-limit bypass header and no lowered cap: the test runs against the production budget
a visitor meets (60 page loads/min per IP hash, 5 posts/hour). Order is deliberate — A (no rate
limit) → B (10 page loads, each one `/api/world`) → C (45 more): 55 of the 60/min budget is consumed
on purpose so the overflow probe trips the limit after a handful of extra calls.

```
Moment load test — https://moment.quez.tech
node v22.22.3 — 2026-12-28T23:03:45.878Z — gates: p95 < 3000 ms and 0 errors

TEST A — 100 concurrent visitors x (/, /vendor/p5.min.js, /vendor/Tone.js, /board) = 400 concurrent requests
  GET /                   n= 100  p50=  912 ms  p95= 1532 ms  p99= 2069 ms  max= 2430 ms  mean=  947 ms  errors=0
  GET /vendor/p5.min.js   n= 100  p50= 1482 ms  p95= 1913 ms  p99= 2238 ms  max= 2239 ms  mean= 1505 ms  errors=0
  GET /vendor/Tone.js     n= 100  p50= 1254 ms  p95= 1659 ms  p99= 2036 ms  max= 3143 ms  mean= 1239 ms  errors=0
  GET /board              n= 100  p50=  918 ms  p95= 1510 ms  p99= 1952 ms  max= 1953 ms  mean=  953 ms  errors=0
  ALL REQUESTS            n= 400  p50= 1160 ms  p95= 1729 ms  p99= 2237 ms  max= 3143 ms  mean= 1161 ms
  wall clock 3161 ms for 400 concurrent requests, 136.40 MB received, 0 errors

TEST B — 10 concurrent headless Chromium contexts loading https://moment.quez.tech/
  vinyl loader            n=  10  p50=  449 ms  p95=  501 ms  p99=  501 ms  max=  501 ms  mean=  451 ms
  first canvas frame      n=  10  p50= 1774 ms  p95= 2114 ms  p99= 2114 ms  max= 2114 ms  mean= 1886 ms
  errors=0 (console, page, request failures and 4xx/5xx responses)

TEST C — 45 concurrent GET /api/world (one IP, real 60/min per-IP-hash limit)
  GET /api/world          n=  45  p50=  493 ms  p95= 1184 ms  p99= 1207 ms  max= 1207 ms  mean=  633 ms
  wall clock 1212 ms for 45 concurrent calls, statuses {"200":45}, 0 errors
  rate-limit proof: HTTP 429 after 10 extra calls — Retry-After=58s, body code RATE_LIMITED

SUMMARY
  Test A: PASS — p95 1729 ms < 3000 ms; errors 0 == 0
  Test B: PASS — all 10 contexts reached the loader (10) and the first frame (10); first-frame p95 2114 ms < 3000 ms; errors 0 == 0
  Test C: PASS — p95 1184 ms < 3000 ms; errors 0 == 0; exceeding 60 loads/min from one IP answers HTTP 429; the 429 carries a RATE_LIMITED body and a Retry-After header
OVERALL: PASS (3/3 tests)
```

How to read it, honestly:

- **What 100 concurrent visitors means here.** 100 parallel `fetch`es per asset from one Node 22
  process (undici's connection pool), measured wall-clock from a home connection in Florida to
  Vercel's `iad1` region. It is a real 400-request burst against the production deployment, not a
  distributed load test from 100 machines — the p50 around 1 s is mostly that uplink, not the
  server. Three runs on the same deployment: A p95 1904 / 1729 / 2190 ms, B 2277 / 2114 / 2115 ms,
  C 1304 / 1184 / 1535 ms — the block above is the second one (`23:03:45Z`), all three passed every
  gate and tripped the `429` after 10–20 extra calls.
- **Test B is the number PLAN Q8 cares about** (p95 first frame under 3 s). `vinyl loader` is the
  SSR frame-0 vinyl record appearing; `first canvas frame` is `window.__MOMENT_DEBUG__` landing,
  i.e. p5 loaded, the canvas created at 800x1000 and the first `renderFrame` painted. Ten Chromium
  contexts on one laptop share one uplink and one CPU, so this is a pessimistic client, not an
  optimistic one. The 1.07 MB `p5.min.js` + 345 KB `Tone.js` are served as immutable files from
  Vercel's edge; they are the reason the number is ~2 s and not ~400 ms.
- **Test C proves the limit still bites.** 45 concurrent calls all answer `200` (the limit is 60, not
  45), then the probe keeps sending in batches until the first `429`, which arrives with
  `Retry-After: 58` and `{ ok: false, code: 'RATE_LIMITED' }` and no 5xx. The limit is real on
  production; nothing in the app was loosened to make this test pass.

### Supabase free-tier ceiling

Measured, not estimated (2026-12-28, the two live moments): a stored snapshot is **18.2 KB**
(`full.webp`, 800x1000, quality 0.94) and its thumbnail is **4.4 KB** (`thumb.webp`, 384x480) —
**23 KB per moment**. The PNG fallback path costs ~250 KB (`canvas.toDataURL('image/png')` measured
245–248 KB), so a browser that cannot encode WebP stores ~10x more. A moment row's public JSON
(including `raw_inputs`) is ~1.5 KB.

| Free-tier limit | What it holds | Real ceiling |
| --- | --- | --- |
| **1 GB Storage** | snapshots + thumbnails in the public `snapshots` bucket | **~43,000 moments** while WebP is used; **~4,000** if every browser fell back to PNG (250 KB + 10 KB thumb). The 2,500–5,000 figure in the brief is the PNG-path estimate. |
| **500 MB database** | `moments`, `reports`, `replay_errors`, `rate_events` | `moments` is ~340,000 rows at 1.5 KB — never the limit. **`rate_events` is.** One row per page load (~100 B with its index): 10,000 loads/day ≈ 1 MB/day ≈ 30 MB/month, and 100,000 loads/day ≈ 300 MB/month. Without pruning the free DB fills in months, not years. |
| **5 GB egress / month** | Storage reads + DB responses | A `/board` view fetches 24 thumbnails (106 KB) plus a 24-record page (36 KB) ≈ **145 KB** → **~34,000 board views/month**. An `/m/[id]` view is ~20 KB → ~250,000. Egress is the first ceiling a site with real traffic hits, long before storage. |
| **Inactivity pause** | free projects pause after a week without activity | The nightly job reads `/api/moments` every day, so the project stays awake as a side effect; `workflow_dispatch` is the recovery path if a schedule ever lapses. |

Vercel's side, for comparison: the hobby allowance (100 GB fast data transfer/month at the time of
writing) covers ~70,000 first visits at 1.4 MB of vendor JS each, and `/vendor/*` is immutable and
cached, so repeat visits are nearly free.

**Recommendations, in the order they will matter:**

1. **Prune `rate_events` on a schedule** — `delete from rate_events where created_at < now() -
   interval '1 day'` once a night (a `pg_cron` job, or one step in the nightly workflow) turns the
   only table that grows unbounded into a 24-hour window. The `(ip_hash, action, created_at)` index
   keeps the check cheap, and nothing reads a row older than the longest window (5 posts/hour).
2. **Keep the WebP path** — it is 11x smaller than PNG and it is the default on every current
   browser; the PNG fallback exists only so a canvas that cannot encode WebP (`toDataURL('image/webp')`
   hands back a PNG) still posts, and a WebP over the 4 MB cap is re-encoded at a lower quality
   before that fallback is taken.
3. **Upgrade when**: Storage passes ~700 MB (~30,000 moments), egress passes ~4 GB/month (~25,000
   board views), or the DB passes ~400 MB from `rate_events` before pruning. Supabase Pro ($25/mo)
   raises the DB to 8 GB and Storage to 100 GB; the cheaper fix for the traffic path alone is to
   move the two objects per moment to a Cloudflare R2 / Vercel Blob bucket behind a custom domain —
   they are write-once, read-many, and `moments.snapshot_path` already keeps the path separate from
   the URL builder in `src/lib/moment-record.ts`.

### v1.1 roadmap (the cut list)

Everything cut from v1 sits on the same stored record and needs no migration: shared presence and
the live visitor count (a `presence` table + a poll endpoint), per-city reverb, pointer motion,
hesitation, repeat-visit tracking, browser language, theme, the WebGL shader layer, and the video
clip. Two operational follow-ups belong with them: scheduled `rate_events` pruning (above) and a
`replay_errors` review loop, since the fallback path already files structured rows there. (The
`v1.1.0` generator version in the registry is the sound revision — sound v2, device input, dwell
drums — not this product cut list.)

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

`v1.1.0` (below) is the latest version: new moments carry device type, the dwell timeline and the
vinyl-bar `sound`, so their `raw_inputs` are the v1.0.0 ten plus `device_type`,
`dwell_threshold_sec` and `dwell_sec`, and their recipe has `sound` + `soundExplanation` instead of
the v1.0.0 `audio` block. v1.0.0 records are unaffected.

## Sound v2 (v1.1.0) — the vinyl-bar record

The owner rejected the cathedral score on 2026-12-29 (*"the current sounds are discomforting"*):
hollow open-fifth voicings, detuned beating, formant noise that read as a ghostly voice, a long
reverb wash. The requested direction is **a vinyl bar on a weekday evening** — the site plays a
record, not an ambient wash. Because v1.0.0 was still unreleased, sound v2 shipped as a **new
generator version** (`v1.1.0`) rather than an edit: `gen-v1.js`, the cathedral score graph and
recipe in `src/audio/cathedral.js`, and the v1.0.0 freeze manifest are untouched (one listener
line in `cathedral.js` did change on 2026-12-29 — `onGesture` now drops an event whose `isTrusted`
is not true, so a script-dispatched keydown cannot start the score; the graph, the recipe and the
sound are the same), so the three posted v1.0.0 moments (seq 33, 35, 40) replay
exactly as before — verified against their stored snapshots (seed + palette hash match, mean pixel
diff 0.27–0.30%, ten rows, no sound row). New moments are created with `v1.1.0`.

### What plays

Every v1.1.0 moment plays one of six lanes. A lane fixes its tempo range, swing, chord grid, bass
pattern and drum pattern; the sound seed then resolves the numbers inside the lane's ranges (tempo,
key, progression, wah rate, crackle density, wow/flutter, room).

| Lane | Id | BPM | Swing | Chords per bar (8th grid) | Bass | Drums | Drums from the start |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Soul jazz | `soul_jazz` | 86–100 | 0.16 | 3 stabs | walking | brush kit | no |
| Jazz funk | `jazz_funk` | 100–116 | 0.12 | 3 syncopated | syncopated | busy hats | no |
| City pop | `city_pop` | 100–118 | 0.08 | 4 stabs | octave pulse | gated backbeat | no |
| Mellow groove | `mellow_groove` | 80–96 | 0.18 | 2 long chords | long roots | soft kick | no |
| Soft house | `soft_house` | 114–124 | 0.05 | 2 offbeat chords | offbeat pulse | four-on-the-floor | **yes** |
| Boom-bap | `boom_bap` | 82–94 | 0.22 | 2 heavy chords | root–fifth | boom-bap kit | **yes** |

Chord voicings are the warm extensions from the brief: `maj7` `[0,4,7,11]`, `m9` `[0,3,7,10,14]`,
`add9` `[0,4,7,14]` — every chord has a third and a colour tone, none is a bare fifth. Progressions
are four diatonic chords per loop from one of four templates (IV–ii–I–vi, I–vi–ii–V, I–IV–ii–vi,
vi–ii–V–I) in one of six warm keys (F2…D3), so a lane is always in tune with itself.

Graph, all Tone.js and no audio files (`src/audio/vinyl-bar.js`):

| Part | Synthesis |
| --- | --- |
| Chords | `PolySynth(FMSynth)` sine carrier + sine modulator, long decay → `AutoFilter` (`lowpass -24`, wah or slow sweep 0.04–0.4 Hz) → `Tone.Reverb` (decay from `sound.reverb.decaySec`, 1.2–2.6 s, wet 0.16–0.24) |
| Bass | `MonoSynth` saw + lowpass envelope, 8-step pattern per bar; a sine sub a **fifth** down (−7 semitones) on beat 1 when `local_midnight` |
| Drums | `MembraneSynth` kick, `NoiseSynth` snare (bandpass 1.9 kHz), `NoiseSynth` hat (highpass 7.2 kHz) → `drumGate` |
| Bell | a quiet sine an octave above the top chord note when `full_moon` |
| Vinyl | pink-noise hiss (bandpass 3.4 kHz) + `NoiseSynth` crackle pops driven by a stored 32-step velocity pattern |
| Rumble | brown-noise lowpass swell, phase-locked to the visual thunderstorm flash |
| Master | `sumBus` → `Vibrato` (wow 0.38–0.7 Hz) → `Vibrato` (flutter 5.2–7.8 Hz) → master gain → `Limiter(-1)` → out |

No melody and no lyric is generated, from the message or otherwise: the six lanes play chord
voicings, bass and drums, and the message only enters the lane pick (as length + mood signature).
The `AudioToggle` mute is the same remembered `moment_muted` key; sound still starts on the first
trusted gesture (typing counts) and there is still no "enable sound" dialog.

**Day/night on the score (design-spec §2).** The same sky `brightness` that paints the palette
sets the base score: `night = 1 - smooth((brightness - .28)/.46)`,
`nightPitchMultiplier = lerp(1, 2/3, night)` and `tempoMultiplier = lerp(1, 1.30, night)` (a
duration factor, so the BPM divides by it). `sound.night` carries the three numbers, `tempoBpm` is
the resulting (slowed) BPM, and the controller converts every pitched note to Hz and multiplies it
by `pitchMultiplier`; at hour 13 the multipliers are 1, at deep night they sit at 2/3 and 1.3×.

### The lane pick (deterministic, weighted, provable)

`selectSoundLane(raw_inputs)` in `src/engine/lanes.js` is pure (no clock, no platform randomness, no
network). For every input `i` with a fixed weight `w_i`, and every lane `l`:

```
r(i, l)  = first 32 bits of SHA-256([version, 'lane-roll', laneId, inputKey, canonicalValue]) / 2^32
score(l) = Σ_i w_i × r(i, l)
lane     = argmax score(l)          (ties — never observed — break on lane order)
```

| Input | Weight | What is hashed |
| --- | --- | --- |
| City | 1.6 | `[city lowercased, country uppercased]` |
| Time of day | 1.4 | hour, 4 decimals, wrapped mod 24 |
| Message | 1.2 | `[length, scale, charVariety, punctuation, capsRatio, emoji]` — the mood signature |
| Typing rhythm | 1.0 | `[pulseRate, jitter, wpm, meanPauseMs, backspaceRatio, hasIntervals]` |
| Temperature | 0.9 | °C, 4 decimals |
| Rain | 0.9 | mm, 4 decimals |
| Cloud cover | 0.8 | %, 0–100 |
| Device | 0.8 | `mobile` \| `tablet` \| `desktop` |
| Wind | 0.7 | `[speed km/h, direction °]` |
| Season | 0.7 | `spring` \| `summer` \| `autumn` \| `winter` |
| Moon phase | 0.6 | 0–1, 4 decimals |

The pick also returns the per-input `value = r(i, lane)`, `score = w_i × value` and
`share = score / total` for the lane that won, plus a stable `hash` over the version, the weights
and all canonical input values. Those are what the explanation screen prints.

Pinned hash vectors (`tests/sound.test.mjs`; `node --test tests/sound.test.mjs` prints them):

| Vector | Lane | Pick hash (first 16) | Score | Runner-up |
| --- | --- | --- | --- | --- |
| A · 7 AM Tokyo desktop | Mellow groove | `b007ffca45bf2b02…` | 6.18 | City pop 5.74 |
| A · 7 AM Tokyo **tablet** | **Soul jazz** | `0f1694f333071629…` | 5.98 | Mellow groove 5.76 |
| A · 7 AM Tokyo mobile | Mellow groove | `ad6f521425483f4e…` | 5.86 | City pop 5.55 |
| B · 7 AM Tokyo desktop | City pop | `9101ddf28a39f97e…` | 7.11 | Soul jazz 6.40 |
| B · 7 AM **Cape Coral** desktop | **Soul jazz** | `849aaf53f38cb350…` | 6.47 | City pop 6.36 |
| A · 6 AM Melbourne mobile | Boom-bap | `0e79a7c6f964699d…` | 6.45 | Mellow groove 6.35 |
| B · 8 AM Osaka mobile | Soft house | `14e671a1ab68acb7…` | 5.97 | Jazz funk 5.96 |
| A · 7 AM Osaka mobile | Jazz funk | `01329701fc8566ab…` | 5.94 | Mellow groove 5.91 |

Rows 1→2 change **only the device type** and the lane flips (Mellow groove → Soul jazz); rows 4→5
change **only the city** and the lane flips (City pop → Soul jazz). The same suite sweeps all
eleven inputs over a fixed grid of records and asserts that each one flips the lane somewhere — the
"any single input change can change the lane" rule is a test, not a claim. The audio parameters are
snapshotted too: `SHA-256(JSON.stringify(recipe.sound))` is pinned per fixture
(`224f0fe6…`, `3feefeb5…`, `94e44388…`), so any change to a groove number needs a new version. That
hash pins the **recipe numbers**, not the rendered waveform — the controller tests pin the mapping
from recipe to graph (decay, pitch multiplier, drum gate, storm phase, output hold).

**Trade-off — weighted hash draw, not an editorial table.** "Rain means jazz" would read nicely but
cannot promise that every input can change the pick, hides the rules where nobody can inspect them,
and cannot be explained honestly without listing secret rules. Here the weights are the whole story
and the explanation screen states the actual arithmetic. The cost is that the pick is not musically
"about" the weather — the lane is a draw with fixed odds per input, not an interpretation.

### The sound row on the explanation screen

`recipe.soundExplanation` adds one row (`data-key="sound"`) in draft and summary modes: the lane
name, the sentence describing the formula with the winning and runner-up scores, then all eleven
inputs sorted by contribution —

```
City — weight 1.6, hashed value 0.69, score 1.11 (17% of the winning score)
Typing rhythm — weight 1, hashed value 0.84, score 0.84 (13% of the winning score)
…
Device — weight 0.8, hashed value 0.39, score 0.31 (5% of the winning score)
```

— followed by the dwell rule ("Drums come in 20 s after the reveal. Drums never change which lane
is picked."). Each term is labelled instead of printed as `a × b = c`, and the sound sentence says
the displayed values are rounded separately, so the row never reads like an exact equation that
does not hold. Every explanation row states its own weight, and the three v1.0.0 sentences that
described the cathedral score are replaced in v1.1.0 so the copy matches the code: the time row now
states the night pitch/tempo reduction and the Device row says it does not change the picture.
v1.0.0 records keep their ten rows and show no sound row.

### Dwell drums (time spent)

The live dwell clock starts at the reveal. At **20 s** (`dwell_threshold_sec`) the drum bus fades in
over 1.2 s; nothing else moves — no re-seed, no lane change, no chord change (asserted: only
`sound.dwell` differs between a 3 s and a 42 s record). Boom-bap and soft house are drum-native, so
their groove plays drums from the start and the gate adds nothing to them; the other four lanes
bring the kit in at the threshold. `dwell_threshold_sec` and `dwell_sec` (time on the page before
posting, to the millisecond) are stored in `raw_inputs` at creation, and replay rebuilds the same
timeline from the stored values (`sound.dwell.drumsOn`). The gate is `isDwellReached(dwellSec,
thresholdSec)`: `elapsed >= threshold`, nothing more.

**Posting freezes the gate to the record.** `Post moment` captures the exact recipe the server will
store (`raw_inputs` with the `dwell_sec` at that click) and its effective gate, then stops the live
dwell timer. When the `201` arrives, the score is fed that captured recipe and the drum gate is
pinned with `audio.freezeDrums(gateOn)` — so a confirmation that was posted at ~1.2 s never gains
drums at the 20 s mark, and a `201` that lands after 20 s (a slow network) is still pinned to the
gate the record was saved with rather than whatever the live timer would have done. A failed save
(server rejection or network failure) re-arms the live timer for the time left on the draft's
clock. The stored record itself is never rewritten, and the score follows `activeRecipe`, which is
the frozen recipe after posting and the live draft before it.

### Device type comes back

Device type is the eleventh input again (PLAN amendment Q12): `detectDeviceType()` reads the user
agent first, then a coarse pointer / `maxTouchPoints` plus viewport width, and falls back to
`desktop` (which is what any server render and headless Chromium see). The server re-validates it in
`sanitizeRawInputs` (`mobile` \| `tablet` \| anything-else-is-desktop), it is stored frozen, and
replay reads the stored value — a device change on the client can never rewrite a posted moment.

### v1.1.0 seed and identity

The picture and the score have separate seeds:

- **Visual seed = the v1.0.0 seed, unchanged** (`deriveSeed`). Grain and spray sample from
  `recipe.seed`, so keeping it device-independent keeps a v1.1.0 frame identical to the v1.0.0 frame
  for the same ten inputs. Device type never changes a pixel (asserted: the same frame for desktop,
  tablet and mobile), per PLAN Q12 as amended: device returns as a **sound-lane** input only.
- **Sound seed = `SHA-256([ 'v1.1.0', <v1.0.0 seed>, device_type, 'sound' ])`** (`deriveSoundSeed`,
  stored on the recipe as `soundSeed`). It feeds every score stream (tempo, key, progression, wah,
  vinyl, room) and the lane pick already hashes device_type with weight 0.8.
- `paletteHash` is the v1.0.0 palette hash unchanged: the palette object *is* the v1.0.0 palette,
  and the replay gate compares the hash against the stored value. `POST /api/moments` derives the
  seed/palette with `getGenerator(generator_version)` instead of hard-coding gen-v1.

**Freeze boundary.** `gen-v1.1.0` was never released — no v1.1.0 record exists in the database — so
the sound-v2 corrections (device-independent visual seed, night pitch/tempo, midnight fifth, decay
from the recipe) landed inside v1.1.0 before the first post. From the first v1.1.0 record on,
v1.1.0 is frozen like v1.0.0: a recipe change ships as `gen-v1.1.1.js` registered in
`registry.js`. The v1.1.0 freeze set is `gen-v1.1.js` + `sound-v2.js` + `lanes.js` (recipe) and the
replay wiring that names the controller: `ReplayPlayer.tsx` dispatches
`SCORE_CONTROLLERS = { 'v1.0.0': cathedral, 'v1.1.0': vinyl-bar }` explicitly and throws for a
version it has no score for.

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
| `POST /api/moments` | Freezes and publishes one moment. 5 posts/hour per IP hash. Only the current generator version (`v1.1.0`) is accepted. |
| `GET /api/moments/[id]` | `{ moment }` for one non-hidden moment, or 404 (missing, hidden, malformed id). |
| `POST /api/moments/[id]/report` | `{ reason? }`; one report per (moment, IP hash); the third distinct report hides the moment in the same transaction. Answers `{ reported, already_reported, hidden }` — never a count. |
| `POST /api/errors` | Client replay errors → `replay_errors`; 202 `{ ok: true }`. Free text is IP-redacted before storage. |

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
`Retry-After` (seconds); 404 `NOT_FOUND`; 500 `STORAGE_FAILED | INSERT_FAILED | QUERY_FAILED |
REPORT_FAILED`; 503 `LIMITER_UNAVAILABLE` with `Retry-After` (the rate limiter could not run —
posts, reports and error reports fail closed; page loads fail open).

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

**The raw IP never leaves `src/lib/abuse.ts` — and never enters free text either.** Requests store
`sha256(ip + IP_HASH_SALT)` only;
the visitor id is an anonymous first-party `moment_vid` cookie (UUID, `HttpOnly`, `SameSite=Lax`,
`Path=/`, one year, `Secure` in production) hashed the same way, and it is validated as a UUID
before use. The salt is required (`assertHashSalt`) — without it routes answer 500 rather than
store weak hashes. Locally, `next start` rewrites `x-forwarded-for` to the socket address, so local
traffic hashes to `::1`; on Vercel the platform sets the header to the real client IP. Geo headers
are only used for display/seed inputs, never for authorisation or rate limiting. Free-text fields a
client controls (`replay_errors.error_text`, `browser`, `generator_version`, `reports.reason`) pass
through `redactIpAddresses()` (`src/lib/moderation-text.ts`) before the insert: IPv4 and IPv6
literals become `[ip]`, while diagnostic codes, messages, timestamps and the rest of the reason
are unchanged. Redaction runs before the length cap, so a truncated address can never survive as a
fragment.

**Rate limits are one transaction, and writes fail closed.** Windows are rolling (`post` 5/hour,
`load` 60/min, `report` 20/hour) and both the count and the recorded event live in
`public.check_rate_limit()` (`supabase/migrations/0002_atomic_rate_and_report.sql`), which takes a
transaction-scoped advisory lock per `(ip_hash, action)`. A concurrent burst therefore serializes:
exactly the quota is recorded, never more, and a refused request is not recorded. When the limiter
itself cannot run, page loads fail open (`degraded: true` — the artwork must still render) and
every write fails closed: posts, reports and error reports answer `503 LIMITER_UNAVAILABLE` and
nothing is written. Counting then inserting from the route, with an open failure mode, was the
old behaviour and is gone.

**Report + auto-hide is one transaction.** `POST /api/moments/[id]/report` calls
`public.report_moment()`: insert the report (`on conflict do nothing` for the same reporter),
count the moment's reports and flip `moments.hidden` at 3 — all under a per-moment advisory lock
and row lock. The route can no longer answer success after a failed hide: either the whole change
commits or the API answers 500 `REPORT_FAILED`. The response is `{ reported, already_reported,
hidden }`; `report_count` is not exposed (design-spec §6). `rate_events` has no pruning job yet —
a nightly delete of rows older than a day is the obvious follow-up (v1.1); the index on
`(ip_hash, action, created_at)` keeps the queries cheap. `POST /api/errors` shares the `report`
bucket so `replay_errors` cannot be flooded.

**A new moment only comes from the current generator, with the server's own threshold.**
`POST /api/moments` accepts only `LATEST_GENERATOR_VERSION` (`isCurrentGenerator`); older
registered versions stay replay-only. The stored `dwell_threshold_sec` comes from the version's
creation configuration (`getGenerationConfig` in `src/engine/registry.js`), never from the
request: a client that sends `dwell_threshold_sec: 5` is still stored with the version's 20 s
(`src/lib/generation-inputs.ts`). `dwell_sec` (how long the visitor actually waited) and
`device_type` are real observations and stay client-supplied, bounded. If the audio repair ever
changes the v1.1.0 recipe, it registers a new version — and that version gets its own
`GENERATION_CONFIG` entry.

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

**The v1.0.0 score (still used by the three v1.0.0 records) is a fixed graph whose levers all come from `recipe.audio`.** Detuned drone (three
oscillators ±cents) through a slow `Tone.AutoFilter` lowpass; four pad layers × three voices
(root/tritone-ish/top spread by `chordWidth`, layer count from `padLayers`) through a lowpass and
two breathing gains; pink noise through three bandpass formants for the choir; one `Tone.Reverb`
whose impulse response is generated locally (decay from `reverbDecaySec`, wet from `reverbWet`);
full-moon shimmer, local-midnight deep fifth and the thunderstorm rumble (sine-squared swell per
8 s cycle) as enable-ramped accents. Night moves every pitch toward `2/3` and slows the swell pace
toward `1.3×` via `nightPitchMultiplier` / `tempoMultiplier`; the typing pulse LFO
(`pulseBpm / 60`, ±1.2 dB on the pad bus) deliberately carries no night multiplier. **The cathedral
score is superseded for new moments** — see "Sound v2 (v1.1.0)" above; `ReplayPlayer` picks the
controller by generator version (`v1.0.0` → cathedral, `v1.1.0` → vinyl-bar), and `/` only ever
plays the vinyl-bar record.

- **Tone.js semantics that shaped the graphs:** connecting a signal *into* a Tone Param makes it a
  pass-through (Tone zeroes its intrinsic value and marks Signals `overridden`, and ramping an
  overridden Signal throws `Value must be within [0, 0]`). The cathedral LFOs therefore carry the
  absolute gain range and its drone cutoff is an `AutoFilter`; in the vinyl-bar graph `AutoFilter.depth`
  is a `Param` (`rampTo`) and `baseFrequency`/`octaves` are plain setters, which is why the wah
  updates in two different ways.
- **Live updates never click:** continuous parameters slew (160 ms on the cathedral graph, 250 ms in
  the vinyl-bar score); the vinyl-bar `updateRecipe` swaps the scheduled `Tone.Sequence` events and
  ramps tempo/swing/wah/vinyl in place so typing never restarts the record. The cathedral graph
  re-renders its reverb tail 400 ms after typing settles (only when `decay` moved by ≥ 0.3 s); the
  vinyl-bar graph fixes its short room tail when the score starts.
- **No "enable sound" dialog:** passive `pointerdown` + `keydown` listeners (installed with the
  shell, not with visual readiness) call `Tone.start()` inside the first trusted gesture — typing
  in the message box counts. **A gesture is never dropped while the Tone bundle loads:** if
  `window.Tone` is not there yet the controller records the activation intent (`state = 'waiting'`,
  `hasPendingIntent()`), and `notifyToneReady()` — called when `loadVendor('Tone')` resolves —
  retries the unlock once. Chromium's sticky activation lets that deferred `resume()` succeed; a
  browser that rejects it, or leaves the promise pending for 3 s (watchdog), drops back to
  `failed` with the listeners still bound, so only a real rejection or stall waits for the next
  trusted gesture. No synthetic event is ever dispatched. Mute ramps the master gain out/in over
  160 ms, persists as `moment_muted` in localStorage, and keeps the graph running so unmute is
  instant. On `/` the unmute click itself calls `startFromGesture()` inside that trusted click; on
  `/board` and `/m/[id]` the click only flips the preference and the replay's effect resumes a
  still-idle graph on the next render, so that resume is deferred — it rides the trusted click, it
  is not synchronous with the native event. Audio failure
  never blocks the art.
- **Only a real gesture starts or resumes the score — after hydration too, not just before it.**
  The pre-hydration bootstrap and both controllers' document listeners apply the same rule: an
  event counts only when the browser marked it `isTrusted === true`, and anything else is dropped
  before any state changes. `src/lib/trusted-input.ts` holds that one predicate for the controls
  wired straight to an activation: the mute toggle (`AudioToggle` hands its click to
  `handleToggleMute` on `/` and to `useMutedPreference` on `/board` and `/m/[id]`), `ReplayPlayer`'s
  play/stop art and `Try replay again` and `Try sound again`, and `Play live replay` on `/m/[id]`,
  which primes the score before `playing` flips. A timer that calls
  `dispatchEvent(new KeyboardEvent('keydown'))` on the message box, or a script that calls
  `button.click()`, therefore leaves `state` at `idle`, `hasPendingIntent()` false and the output at
  zero RMS — even where a browser's autoplay policy would have allowed the sound. Real keyboard
  input is unaffected: Enter and Space on a button are the browser's own trusted click. Deferred
  work never invents activation — the Tone-delay retry, the 3 s watchdog and the replay gate only
  replay an activation that already arrived on one of those boundaries, which is why the
  effect-driven resume in `ReplayPlayer` (a retry click, or an unmute after priming while muted)
  cannot be reached without a trusted click first.
- **A gesture made *before* hydration counts too.** `/` is server-rendered, so the message box is
  visible and typable before any Next client chunk has arrived, and a click or key in that window
  used to be lost: the controller did not exist yet, so nothing recorded it and the score stayed
  silent until a second gesture. `src/lib/first-gesture.js` closes that gap from the HTML itself:
  `page.tsx` inlines `firstGestureBootstrapScript()` as a `<script data-moment-first-gesture="1">`,
  which is `installFirstGesture.toString()` — the same self-contained ES5 function (no imports, no
  closure, nothing outside `(window, document)`) the unit tests drive, so the built and tested
  bytes are one function. On the first trusted event (`pointerdown`, `keydown` or `touchend`,
  `event.isTrusted === true` only) it records the gesture at `window.__MOMENT_FIRST_GESTURE__ =
  { kind, at, context, contextState, error, take }` **and** creates one `AudioContext` and calls
  `resume()` inside that event — the only moment a browser is guaranteed to allow it. It stays
  bound until the score takes over (`take()`), so an event that was not enough on a given browser
  (an iOS tap that only grants activation at `touchend`) is completed by the next real gesture on
  the same context. `take()` is single-shot: it consumes the record, so a later page view in the
  same document (client-side navigation back to `/`) cannot adopt the old gesture and starts only
  on one of its own. When the controller mounts, `attachGestureUnlock()` adopts both halves: the
  record becomes the remembered activation (`state = 'waiting'`, `hasPendingIntent()` true, so the
  Tone-delay path above applies unchanged) and the context is handed to Tone with
  `Tone.setContext(new Tone.Context({ context }))` before `Tone.start()`, so the deferred start
  runs in a context that is already running. Nothing plays without a gesture: no gesture means no
  context, no intent, no sound — and the textarea is still the same uncontrolled element, so text
  typed before hydration is kept.
- **Browser-policy limits, stated plainly.** The bootstrap spends the gesture where it happens and
  never invents a second one. Where a browser refuses to create a context inside the event (the
  record still exists and `error` names the refusal), or rejects / never settles the deferred
  `Tone.start()`, the controller falls back to its watchdog and the next trusted gesture starts the
  score: a prompt never appears and nothing autoplays. Engines with per-handler activation (older
  iOS Safari, some Android WebViews) depend on the second event of the same tap resuming the
  context the bootstrap already created, and a browser that prefers `webkitAudioContext` is
  covered. The limits cannot be proven in this harness: the Playwright browsers start an
  `AudioContext` with no recognised gesture at all (measured: Chromium reads `running` at
  construction, WebKit's `resume()` resolves), so the E2E suite proves the app's own contract —
  the gesture was recorded before hydration, was adopted, and one gesture with no second one is
  what starts the score — not the autoplay policy itself. On a real browser that policy is the
  reason the context is created and resumed inside the gesture rather than deferred.
- **Diagnostics:** `window.__MOMENT_DEBUG__` carries `{ seed, paletteHash, generatorVersion,
  tSeconds }` from the canvas. `window.__MOMENT_AUDIO__` is a **read-only facade** built by
  `src/audio/diagnostics.js` (`publishAudioDiagnostics`), never the score controller: a frozen
  object of the observational getters the score implements — `getState()`, `getLevel()` (RMS of the
  last 256 post-limiter samples), and on the vinyl-bar score `getLane()`, `getDrumsOn()`,
  `hasPendingIntent()`, `getRumbleLevel()` and `getActivation()` (`{ early, kind, at,
  contextAdopted, contextState }`, which says whether a pre-hydration gesture started the score and
  whether Tone is playing in the context that gesture unlocked). The cathedral (v1.0.0) score
  publishes only `getState()` and `getLevel()`. No handle carries `startFromGesture`,
  `attachGestureUnlock`, `notifyToneReady`, `holdSilent`, `updateRecipe`, `setMuted`, `setDrumsOn`,
  `freezeDrums`, `resetDrumsGate` or `dispose` — a browser script cannot start the score without a
  gesture, release the replay's silent gate, mute it, feed it a recipe or dispose its graph. Each
  publication returns an identity-checked release, so stopping or unmounting one player never
  clears a different player's handle. Every site (`src/app/page.tsx` and both sites in
  `src/components/ReplayPlayer.tsx`) publishes through the same helper. `window.__MOMENT_FIRST_GESTURE__`
  is the bootstrap's own record. Those getters are how the headless checks prove the score is
  audible, that the right lane is playing, that the dwell gate opened and that the storm swell
  follows the visual clock.

**Zero third-party requests, including the one p5 used to make on its own.** p5 2.x ships an i18n
loader that, at bundle evaluation, tries to fetch `./<navigator.language>.json` and then a
translation JSON from its jsDelivr path — and it only skips both when a cached blob exists in
`localStorage`. A private-mode or storage-blocked browser therefore produced a third-party
request no matter what the page did. The vendored bundle is now the pinned upstream 2.4.0 bytes
plus one documented patch (`vendor-patches/p5-2.4.0-disable-runtime-translations.json`) that
replaces the loader with an already-resolved promise; p5 keeps its built-in English messages.
`scripts/sync-vendor.mjs` applies the patch, asserts the target matches exactly once, and pins
both the upstream and the vendored checksums in `docs/vendor-pins.json`; `tests/ui.test.mjs`
recomputes upstream + patch = vendored and asserts the translation path is absent, and
`tests/e2e/vendor.spec.ts` drives `/` in Chromium with storage blocked two ways (access throws;
writes rejected) and asserts the first paint, the reveal and that every request stays on our
origin. `prefetch={false}` on the `/m/[id]`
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

**The audio starts from the tap itself.** The tap on `Play` is the autoplay gesture: the tap
handler primes the score synchronously (`primeFromTap`: controller created, recipe fed, context
resumed, output held at zero with `holdSilent(true)`), so the activation is captured before the
snapshot gate and the Tone wait can run. Only when the gate passes does `startReplay` release the
hold and let the score ramp in (and `failReplay` disposes the primed graph if it does not), so the
gate still decides whether a sample is ever heard. The canvas then begins advancing from
`snapshot_t` so the live replay visibly continues the frame the snapshot froze. Tone is warmed on
mount (`VendorScripts`); if a tap lands while the bundle is still loading, the controller keeps
the tap's intent (`waiting`) and `notifyToneReady()` starts it when Tone lands. One controller
exists at a time: a second tap on the board stops the first player, playing pauses when the report
dialog opens, when the card scrolls fully out of view and when the page is left. A refused autoplay
never kills the art — the banner offers `Try sound again`.

**One timeline for the picture and the thunderstorm.** The vinyl-bar controller takes an optional
`getTimelineSeconds` provider; `page.tsx` and `ReplayPlayer` pass the canvas's painted `t`
(`getTimeSeconds()`), and the rumble swell reads that instead of its own elapsed time. A replay
that starts from a nonzero `snapshot_t` therefore swells in the same phase as the flash on screen
(unit-tested with a score that starts at t = 1 s, inside the 0.2–2.0 s window).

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
`notFound()` for a malformed id, a missing row or a hidden one, and builds the explanation rows
(ten for v1.0.0; eleven plus the sound-lane row for v1.1.0) with
`getGenerator(moment.generator_version).buildRecipe(moment.raw_inputs)` *on the server* — so the
explanation survives even when the live replay cannot start, and never depends on the viewer's
clock, weather or location. The client only renders it.

**The E2E suite runs against the built app and a disposable backend.** `npm run verify` is
`test:unit && build && test:e2e`; Playwright boots `next start` on :3100 (`E2E_PORT` overrides it)
and runs five specs in each of two projects (desktop 1280x800, mobile 390x844), so almost every
assertion is made twice: `smoke.spec.ts` (10 tests: first paint, worlds, editing, posting, snapshot
diff, fallback, revisit, replay, report, board playback), `audio-v2.spec.ts` (the QA-01
first-gesture keyboard and touch cases with a held Tone bundle, the QA-02 post-freeze case staying
past 20 s, the late-201 race, the failed-save draft clock on desktop, stored replay, the
replay-tap activation/cancel flow, and the held-client-chunk case where one trusted key/tap on the
server-rendered message box starts the score with no second gesture), `legacy-v1.spec.ts` (the
v1.0.0 compatibility gate on the pinned fixtures), `vendor.spec.ts` (storage blocked two ways,
zero external/CDN requests) and
`moderation.spec.ts` (report/hide, quotas, concurrency, limiter outage, redaction, create rules).
It records every request and fails on any host other than our origin and the snapshot bucket (the
CDN list is named explicitly), fails on console/page errors, and fails on a 4xx/5xx it did not
provoke. It measures the things a screenshot cannot: the world-vs-world canvas difference (36%),
the message-edit repaint, and the replay-vs-snapshot pixel difference (0.27%). `workers: 1` is not
a speed compromise — the suite shares one run's database budget and its own per-run `IP_HASH_SALT`.
The write suite only runs against an explicitly disposable backend (`E2E_BACKEND=disposable`, never
the shared project — see *Isolated verification* above); every moment it posts is tracked by exact
id in the run ledger (`trackMoment`), so `global-teardown.ts` deletes exactly those rows/keys and
the run's own rate buckets, proves the unrelated sentinel set survived, and leaves nothing else
behind. `audio-v2.spec.ts` resets only the run's own posting budget after its posts
(`resetRunPostBudget`).

## Not in v1

- Presence, per-city reverb, pointer motion, hesitation, repeat-visit tracking, browser language,
  theme, the WebGL shader layer, the video clip and accounts — the v1.1 cut list (see the roadmap
  above; all of it rides on the same stored record).
- Rate-event pruning: `rate_events` rows are never deleted in v1, which is the first free-tier
  ceiling in the analysis above — a nightly delete is the first v1.1 job.
- A `replay_errors` review loop: the fallback path files structured rows and nothing reads them yet.

## Third-party

- **p5.js 2.4.0** — LGPL-2.1. Upstream bundle in `public/vendor/p5.min.js` with one documented,
  pinned modification: p5's runtime translation fetcher is disabled so the library never issues a
  third-party request (see `vendor-patches/` and `docs/vendor-pins.json`; the upstream checksum is
  recorded alongside the vendored one). Licence text in `public/vendor/p5.LICENSE.txt`.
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
