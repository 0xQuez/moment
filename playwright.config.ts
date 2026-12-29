// Moment — Playwright configuration (design-spec §7 QA gate; PLAN "nightly job = GitHub Actions
// schedule + Playwright").
//
// `npm run verify` runs `test:unit`, then `next build`, then this suite. The web server is booted
// from the production build on its own port (see tests/e2e/app-url.ts), so a dev server someone
// left on :3000 can never be tested by accident. Two projects cover the two reference viewports;
// they run one after another (workers: 1) because the suite shares one Supabase project and one
// per-IP posting budget.

import { defineConfig } from '@playwright/test';

import { APP_URL, E2E_PORT } from './tests/e2e/app-url';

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
  },
});
