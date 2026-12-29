# AGENTS.md — rules for anyone (human or agent) changing this repo

Moment v1. Read `SPEC.md` (owner's brief) and `PLAN.md` (locked decisions) before touching code.

## Non-negotiables

- **The engine is pure.** `src/engine/gen-v1.js`, `src/engine/prng.js`, and `src/engine/astro.js` must contain zero `Math.random`, zero `Date.now()`, zero `new Date()`, zero `performance.now`, zero network calls, and no `window`/`document` access. Every value comes from the stored record. If a date is needed, pass it in as an argument.
- **Generators freeze.** `gen-v1.js` is immutable after the first posted moment. Fixes ship as a new patch file (`gen-v1.0.1.js`) registered in `src/engine/registry.js`; old moments keep the version they were created with. A patch version must render identically to the snapshots it replaces.
- **No CDN.** Every library is pinned to an exact version and self-hosted in `public/vendor/` (p5, Tone.js). Zero external `<script>`, `<link>`, or font requests. No `^` or `~` in `package.json`.
- **No raw IPs, ever.** Never store, log, or display an IP address. Always `sha256(ip + IP_HASH_SALT)` (server-side only; `IP_HASH_SALT` lives in env, never in the repo).
- **No secrets in git.** `.env.local` is gitignored and must never be committed or pasted into tickets/comments. `.env.example` holds keys with empty values.
- **Validate with `npm run verify`** (unit + determinism hash vectors + snapshot diff + Playwright desktop/mobile smoke) before calling any change done. Never delete, skip, or weaken a test.

## Scope (v1 cut list)

Out of scope for v1 — do not build, do not scaffold, do not "just add a hook for": shared presence / live visitor count, per-city reverb, pointer motion, hesitation, repeat-visit tracking, browser language, theme, WebGL shader layer, the video clip, and accounts. All of them sit on the same stored record and ship in v1.1.

## Data

- Supabase project `moment`; migration lives in `supabase/migrations/0001_init.sql`.
- RLS is on for `moments`, `reports`, `rate_events`, `replay_errors`. `anon` may only `select` from `moments` where `hidden = false`. All writes happen in Next.js API routes with `SUPABASE_SERVICE_ROLE_KEY` — never from the browser.
- Storage bucket `snapshots` is public-read; writes are server-side (service role) only.
- `moments.raw_inputs` is frozen at creation. Never re-fetch live data (weather, moon, clock) at replay or render time.
- One moment globally per UTC day may hold `flags.first_of_utc_day = true` (partial unique index enforces it; treat the conflict as "someone else got it" and continue without the flag).

## Style

- Keep it small and direct. No abstraction layer for a single call site.
- Plain human language in any user-facing explanation text — it must describe what the code actually computes.
- Docs for every change: update the README for design choices and trade-offs, not changelogs.
