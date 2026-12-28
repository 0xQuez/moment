# Moment

A website that gives every visitor a one-of-a-kind visual and sound experience, generated from
who they are, where they are, and what is happening around them right now. The brief is
[`SPEC.md`](./SPEC.md); the locked decisions are [`PLAN.md`](./PLAN.md); the rules for changing
this repo are [`AGENTS.md`](./AGENTS.md).

Status: **scaffold + pure engine**. `src/engine/` is complete for generator `v1.0.0` and covered by
the determinism suite. The page, audio graph, editor, posting, board and API routes land in the
next milestones (M2+M3, M4a, M4b).

## What is here

| Path | What it is |
| --- | --- |
| `src/engine/prng.js` | Pure JS SHA-256, `hashString()`, sfc32 `createPrng()`, seeded `makeNoise2D()`. |
| `src/engine/astro.js` | Moon phase from a UTC ISO string, season from month+latitude, local-midnight test. |
| `src/engine/gen-v1.js` | `deriveSeed`, `buildRecipe`, `renderFrame` and the ten-input maths. **Frozen after the first post.** |
| `src/engine/tokens-v1.js` | Frozen copy of the design tokens the engine consumes (generated; see below). |
| `src/engine/registry.js` | `getGenerator(version)` → the module that renders that version. |
| `public/vendor/` | Byte-identical `p5.min.js` + `Tone.js` plus their licence files. |
| `scripts/sync-vendor.mjs` | Copies the bundles out of `node_modules`, asserts SHA-256, writes `docs/vendor-pins.json`. |
| `scripts/sync-engine-tokens.mjs` | Regenerates `src/engine/tokens-v1.js` from `docs/design-tokens.json`. |
| `tests/determinism.test.mjs` | Purity, golden hash vectors, ten-input sensitivity, rare traits, day/night, renderer, pins. |
| `docs/design-spec.md` | The visual/UI spec the engine implements (sections 2, 3, 5). |
| `docs/research-pins.md` | Library pins, Open-Meteo contract, Vercel geo headers, slur filter. |

## Commands

```bash
npm install              # exact pins only (no ^ or ~ anywhere in package.json)
npm run sync-vendor      # re-copy p5/Tone from node_modules, verify sha256, rewrite docs/vendor-pins.json
npm run test:determinism # the engine suite: purity + golden hashes + sensitivity + renderer
npm run test:unit        # every tests/*.test.mjs
npm run build            # next build (turbopack + TypeScript)
npm run verify           # test:unit && build — the gate for any engine change
```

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

## Not in this milestone

- `/api/*` routes, Supabase writes, snapshots, rate limits (M4a).
- The `/` experience, vinyl loader, message field, editor, posting, `/board`, `/m/[id]` (M2+M3, M4b).
- The Tone.js score itself — `recipe.audio` carries every parameter it needs (`baseFreq`,
  `nightPitchMultiplier`, `tempoMultiplier`, `chordWidth`, `padLayers`, `reverbDecaySec`,
  `reverbWet`, `pulseBpm`, `rareEffects`) and `Tone.Reverb` is the single reverb (see
  `docs/research-pins.md` §1.3).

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
