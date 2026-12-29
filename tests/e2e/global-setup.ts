// Moment — global setup for the isolated E2E suite.
//
// Nothing is cleared here. The run starts on a disposable backend that must be EMPTY (a non-empty
// one is refused, so the suite can never touch somebody's rows), seeds the three pinned v1.0.0
// records the compatibility gate replays and the unrelated sentinel set teardown proves survives,
// and writes the run context every process shares.

import { adminClient, seedIsolatedBackend } from './db';
import { ensureRunContext } from './run-context';

export default async function globalSetup(): Promise<void> {
  const run = ensureRunContext();
  const { legacy, sentinel } = await seedIsolatedBackend(adminClient());
  console.log(
    `[e2e] run ${run.runId}: seeded ${legacy} pinned v1.0.0 record(s) + sentinel ${sentinel.momentId} ` +
      `(unrelated row, must survive); per-run ip hash salt is set for the app under test`,
  );
}
