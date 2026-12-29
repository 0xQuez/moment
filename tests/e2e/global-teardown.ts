// Moment — after the suite: remove every moment the E2E run posted (message prefixed
// `e2e-smoke`) plus its Storage objects, reports and replay-error rows, so the public board that
// a human looks at afterwards holds only real moments. The run's own rate-limit rows are cleared
// too — the suite is the only local client, so nothing else loses budget.

import { adminClient, clearRateEvents, deleteSyntheticMoments } from './db';

export default async function globalTeardown(): Promise<void> {
  const client = adminClient();
  const cleanup = await deleteSyntheticMoments(client);
  const cleared = await clearRateEvents(client);
  console.log(
    `[e2e] cleaned up ${cleanup.moments} synthetic moment(s), ${cleanup.objects} storage object(s), ` +
      `${cleanup.reports} report(s), ${cleanup.replayErrors} replay error row(s); cleared ${cleared} rate_events row(s)`,
  );
}
