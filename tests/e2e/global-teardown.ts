// Moment — global teardown for the isolated E2E suite.
//
// Deletes exactly what this run created — its moments (by id, from the ledger), their Storage
// objects (by key), their reports and replay errors (by the recorded moment ids) and its
// rate-limit rows (by the run's own bucket hashes) — then asserts the unrelated sentinel set is
// intact, asserts the run left nothing else behind, and only then removes the sentinels by their
// exact ids. Nothing is deleted by scanning a table for a prefix, a marker or a timestamp.

import { adminClient, cleanupRun } from './db';

export default async function globalTeardown(): Promise<void> {
  const cleanup = await cleanupRun(adminClient());
  console.log(
    `[e2e] cleaned up exactly this run: ${cleanup.moments} moment(s), ${cleanup.storageObjects} storage object(s), ` +
      `${cleanup.reports} report(s), ${cleanup.replayErrors} replay error row(s), ${cleanup.rateEvents} rate_event row(s); ` +
      `unrelated sentinel + rate bucket survived; removed ${cleanup.deletedSentinelRows} sentinel row(s)/object(s)`,
  );
}
