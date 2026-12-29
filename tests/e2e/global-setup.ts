// Moment — the E2E suite clears its own rate-limit budget before the first test.
//
// Every local request hashes to the same IP hash, and the API keeps 5 posts/hour per hash. A
// second `npm run verify` inside an hour would otherwise hit `429` and look like a product bug.
// Nothing else is touched here — synthetic moments are removed in global-teardown.ts.

import { clearRateEvents, adminClient } from './db';

export default async function globalSetup(): Promise<void> {
  const cleared = await clearRateEvents(adminClient());
  console.log(`[e2e] cleared ${cleared} rate_events row(s) so this run has its own posting budget`);
}
