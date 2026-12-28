// Moment — where the E2E suite talks to the app.
//
// `npm run verify` builds first and then runs Playwright against `next start` on this port (not
// 3000, so a dev server someone left running can never be mistaken for the build under test).

export const E2E_PORT = 3100;
export const APP_URL = process.env.PW_BASE_URL ?? `http://localhost:${E2E_PORT}`;
