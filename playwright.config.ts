// Moment — Playwright configuration (design-spec §7 QA gate; PLAN "nightly job = GitHub Actions
// schedule + Playwright").
//
// `npm run verify` runs `test:unit`, then `next build`, then this suite. The web server is booted
// from the production build on its own port (see tests/e2e/app-url.ts), so a dev server someone
// left on :3000 can never be tested by accident. Two projects cover the two reference viewports;
// they run one after another (workers: 1) because the suite shares one run's database budget.
//
// ISOLATION: the suite writes to its database, so it only runs against an explicitly disposable
// backend (`E2E_BACKEND=disposable` + SUPABASE_* pointing at it — never the shared project; the
// gate lives in tests/e2e/db.ts and is checked here before anything boots). The app under test
// receives that same backend plus a per-run IP_HASH_SALT, so this run's rate-limit buckets cannot
// collide with any other. `node scripts/e2e-isolated.mjs -- npm run verify` boots a fresh local
// PostgreSQL + PostgREST + storage edge, runs the command, and throws it away.

import { defineConfig } from '@playwright/test';

import { APP_URL, E2E_PORT } from './tests/e2e/app-url';
import { assertDisposableBackend } from './tests/e2e/db';
import { ensureRunContext } from './tests/e2e/run-context';

// Fail before the web server boots (and before a single row is written) when the environment is
// not an explicitly disposable backend.
assertDisposableBackend();
const run = ensureRunContext();

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  outputDir: 'test-results',
  globalSetup: './tests/e2e/global-setup.ts',
  globalTeardown: './tests/e2e/global-teardown.ts',
  use: {
    baseURL: APP_URL,
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
    },
    {
      name: 'mobile',
      use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 },
    },
  ],
  webServer: {
    command: `npm run start -- -p ${E2E_PORT}`,
    url: APP_URL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...(process.env as Record<string, string>),
      E2E_RUN_ID: run.runId,
      IP_HASH_SALT: run.ipHashSalt,
    },
  },
});
