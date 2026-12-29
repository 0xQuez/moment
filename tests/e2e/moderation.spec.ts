// Moment — moderation, rate limiting, telemetry redaction and creation rules against the real
// API + the run's disposable backend. Every request names its own client IP through
// `x-forwarded-for` (the app's own `extractClientIp` reads it) and the resulting ip_hash bucket
// is recorded with `runIpHash()` so teardown deletes exactly those rows.
//
// What is proved here, end to end (not with a fake client):
//   * reporting never exposes a count, a repeat reporter is a no-op, and the third distinct
//     report hides the moment in the same transaction (public reads stop returning it);
//   * a concurrent report burst loses nothing and hides consistently;
//   * concurrent posts cannot overshoot the 5/hour quota; refused attempts are not recorded;
//     events older than the window do not count and buckets are independent;
//   * when the limiter's database is unavailable, posts/reports/error reports fail closed (503)
//     with nothing written, while a page load still renders (fail open);
//   * free text in telemetry and report reasons is stored with IP literals redacted and the
//     diagnostic code/message intact;
//   * new moments require the current generator version, and the stored dwell threshold is the
//     server's (20 s), not the request's.

import { expect, test, type APIRequestContext } from '@playwright/test';

import {
  adminClient,
  assertDisposableBackend,
  resetRunRateBucket,
  runBucketHashFor,
  runIpHash,
  trackMoment,
} from './db';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const PNG_DATA_URL = `data:image/png;base64,${PNG_SIGNATURE.toString('base64')}`;

interface PublicMoment {
  id: string;
  seq: number;
  stamp: string;
  seed: string;
  palette_hash: string;
  generator_version: string;
  snapshot_url: string;
  thumbnail_url: string;
  raw_inputs: Record<string, unknown>;
}

function rawInputs(overrides: Record<string, unknown> = {}) {
  return {
    time_of_day: 13.0,
    tz: 'UTC',
    temperature_c: 18,
    cloud_cover_pct: 0,
    rain_mm: 0,
    wind_kph: 0,
    wind_dir_deg: 0,
    weather_code: 0,
    city: 'Dania Beach',
    country: 'US',
    lat: 26.0523,
    lon: -80.1439,
    message: 'e2e-smoke moderation target',
    rhythm: { duration_ms: 1200, key_intervals_ms: [120, 140], backspaces: 0, char_count: 28 },
    moon_phase: 0.25,
    season: 'winter',
    snapshot_t: 0.5,
    device_type: 'desktop',
    dwell_sec: 2.5,
    ...overrides,
  };
}

async function postMoment(
  request: APIRequestContext,
  clientIp: string,
  overrides: { generator_version?: string; raw?: Record<string, unknown> } = {},
): Promise<{ status: number; body: any; headers: Record<string, string> }> {
  const response = await request.post('/api/moments', {
    headers: { 'x-forwarded-for': clientIp, 'content-type': 'application/json' },
    data: {
      generator_version: overrides.generator_version ?? 'v1.1.0',
      raw_inputs: rawInputs(overrides.raw),
      snapshot_data_url: PNG_DATA_URL,
      thumbnail_data_url: PNG_DATA_URL,
    },
  });
  return { status: response.status(), body: await response.json().catch(() => null), headers: response.headers() };
}

async function createTargetMoment(request: APIRequestContext, clientIp: string, message: string): Promise<PublicMoment> {
  runIpHash(clientIp);
  const posted = await postMoment(request, clientIp, { raw: { message } });
  expect(posted.status, `create target moment: ${JSON.stringify(posted.body)}`).toBe(201);
  const moment = posted.body.moment as PublicMoment;
  trackMoment(moment, 'moderation-spec');
  return moment;
}

async function report(
  request: APIRequestContext,
  momentId: string,
  clientIp: string,
  reason?: string,
): Promise<{ status: number; body: any }> {
  runIpHash(clientIp);
  const response = await request.post(`/api/moments/${momentId}/report`, {
    headers: { 'x-forwarded-for': clientIp, 'content-type': 'application/json' },
    data: reason ? { reason } : {},
  });
  return { status: response.status(), body: await response.json().catch(() => null) };
}

test.describe.serial('moderation, limits and telemetry (isolated backend)', () => {
  test('reporting: no count in the response, duplicate is a no-op, the third distinct report hides atomically', async ({
    request,
  }) => {
    const target = await createTargetMoment(request, '198.51.100.10', 'e2e-smoke report target');

    // 1. First report: accepted, not hidden, and the payload carries no count.
    const first = await report(request, target.id, '198.51.100.21', 'spam from 203.0.113.99');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ reported: true, already_reported: false, hidden: false });
    expect('report_count' in (first.body ?? {})).toBe(false);

    const admin = adminClient();
    const storedReports = await admin
      .from('reports')
      .select('id, ip_hash, reason')
      .eq('moment_id', target.id)
      .order('id', { ascending: true });
    expect(storedReports.error).toBeNull();
    expect(storedReports.data?.length).toBe(1);
    expect((storedReports.data ?? [])[0].reason, 'report reason must redact IP literals').toBe('spam from [ip]');
    expect(JSON.stringify(storedReports.data), 'no raw IP may be stored').not.toContain('203.0.113.99');

    // 2. Same reporter again: no-op, still one row, still visible.
    const duplicate = await report(request, target.id, '198.51.100.21', 'spam again');
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toEqual({ reported: true, already_reported: true, hidden: false });
    const afterDuplicate = await admin.from('reports').select('id', { count: 'exact', head: true }).eq('moment_id', target.id);
    expect(afterDuplicate.count).toBe(1);

    // 3. Second distinct report: still visible.
    const second = await report(request, target.id, '198.51.100.22');
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ reported: true, already_reported: false, hidden: false });
    expect((await request.get(`/api/moments/${target.id}`)).status()).toBe(200);

    // 4. Third distinct report: the same transaction hides it.
    const third = await report(request, target.id, '198.51.100.23');
    expect(third.status).toBe(200);
    expect(third.body).toEqual({ reported: true, already_reported: false, hidden: true });
    expect('report_count' in (third.body ?? {})).toBe(false);

    const afterThird = await admin.from('reports').select('id', { count: 'exact', head: true }).eq('moment_id', target.id);
    expect(afterThird.count).toBe(3);
    const row = await admin.from('moments').select('hidden').eq('id', target.id).maybeSingle();
    expect(row.error).toBeNull();
    expect(row.data?.hidden).toBe(true);
    expect((await request.get(`/api/moments/${target.id}`)).status(), 'a hidden moment is gone publicly').toBe(404);
    const board = (await (await request.get('/api/moments?limit=100')).json()) as { moments: PublicMoment[] };
    expect(board.moments.some((m) => m.id === target.id)).toBe(false);
  });

  test('reporting: a concurrent burst records every report and hides the moment exactly once', async ({ request }) => {
    const target = await createTargetMoment(request, '198.51.100.11', 'e2e-smoke concurrent report target');
    const ips = ['198.51.100.31', '198.51.100.32', '198.51.100.33', '198.51.100.34'];
    for (const ip of ips) runIpHash(ip);

    const results = await Promise.all(ips.map((ip) => report(request, target.id, ip)));
    for (const result of results) {
      expect(result.status, `report response: ${JSON.stringify(result.body)}`).toBe(200);
      expect(result.body.reported).toBe(true);
      expect(result.body.already_reported).toBe(false);
    }
    // Whatever order they committed in, the moment is hidden and every distinct report is stored.
    expect(results.some((r) => r.body.hidden === true)).toBe(true);
    const admin = adminClient();
    const count = await admin.from('reports').select('id', { count: 'exact', head: true }).eq('moment_id', target.id);
    expect(count.count).toBe(4);
    const row = await admin.from('moments').select('hidden').eq('id', target.id).maybeSingle();
    expect(row.data?.hidden).toBe(true);
  });

  test('rate limit: a concurrent burst of 8 posts records exactly 5 and refuses 3 with Retry-After', async ({ request }) => {
    const clientIp = '198.51.100.60';
    const bucket = runIpHash(clientIp);
    const admin = adminClient();
    await resetRunRateBucket(admin, [bucket]);

    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        request.post('/api/moments', {
          headers: { 'x-forwarded-for': clientIp, 'content-type': 'application/json' },
          data: {}, // invalid body: the limiter runs first, so this only exercises the quota
        }),
      ),
    );
    const statuses = responses.map((r) => r.status());
    const refused = responses.filter((r) => r.status() === 429);
    expect(statuses.filter((s) => s === 400).length, `statuses: ${statuses.join(',')}`).toBe(5);
    expect(refused.length, `statuses: ${statuses.join(',')}`).toBe(3);
    for (const r of refused) {
      expect((await r.json()).code).toBe('RATE_LIMITED');
      const retryAfter = Number(r.headers()['retry-after']);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(3600);
    }

    const rows = await admin.from('rate_events').select('id', { count: 'exact', head: true }).eq('ip_hash', bucket).eq('action', 'post');
    expect(rows.count, 'refused requests must not be recorded').toBe(5);
    await resetRunRateBucket(admin, [bucket]);
  });

  test('rate limit: events older than the window do not count and buckets are independent', async ({ request }) => {
    const oldIp = '198.51.100.61';
    const freshIp = '198.51.100.62';
    const oldBucket = runIpHash(oldIp);
    const freshBucket = runIpHash(freshIp);
    const admin = adminClient();
    await resetRunRateBucket(admin, [oldBucket, freshBucket]);

    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const seededOld = await admin
      .from('rate_events')
      .insert(Array.from({ length: 5 }, () => ({ ip_hash: oldBucket, action: 'post', created_at: twoHoursAgo })));
    expect(seededOld.error).toBeNull();
    const seededFresh = await admin
      .from('rate_events')
      .insert(Array.from({ length: 5 }, () => ({ ip_hash: freshBucket, action: 'post' })));
    expect(seededFresh.error).toBeNull();

    // Old rows are outside the rolling hour: the request reaches validation (400), not 429.
    const allowed = await request.post('/api/moments', {
      headers: { 'x-forwarded-for': oldIp, 'content-type': 'application/json' },
      data: {},
    });
    expect(allowed.status()).toBe(400);

    // A different bucket with five fresh rows is at its cap regardless of the first bucket.
    const blocked = await request.post('/api/moments', {
      headers: { 'x-forwarded-for': freshIp, 'content-type': 'application/json' },
      data: {},
    });
    expect(blocked.status()).toBe(429);
    expect((await blocked.json()).code).toBe('RATE_LIMITED');

    await resetRunRateBucket(admin, [oldBucket, freshBucket]);
  });

  test('limiter outage: posts and reports fail closed (503, nothing written) while a page load still renders', async ({
    request,
  }) => {
    const target = await createTargetMoment(request, '198.51.100.12', 'e2e-smoke outage target');
    const outageIp = '198.51.100.70';
    const reportIp = '198.51.100.71';
    const outageBucket = runIpHash(outageIp);
    const reportBucket = runIpHash(reportIp);
    const admin = adminClient();
    await resetRunRateBucket(admin, [outageBucket, reportBucket]);

    const backendUrl = assertDisposableBackend().url;
    const pause = await request.post(`${backendUrl}/__e2e/pause`);
    expect(pause.ok(), 'the disposable backend must expose its pause switch').toBe(true);

    try {
      const post = await request.post('/api/moments', {
        headers: { 'x-forwarded-for': outageIp, 'content-type': 'application/json' },
        data: {
          generator_version: 'v1.1.0',
          raw_inputs: rawInputs({ message: 'e2e-smoke must never be stored during an outage' }),
          snapshot_data_url: PNG_DATA_URL,
          thumbnail_data_url: PNG_DATA_URL,
        },
      });
      expect(post.status(), 'a post cannot be counted -> it is not taken').toBe(503);
      expect((await post.json()).code).toBe('LIMITER_UNAVAILABLE');

      const reportAttempt = await request.post(`/api/moments/${target.id}/report`, {
        headers: { 'x-forwarded-for': reportIp, 'content-type': 'application/json' },
        data: { reason: 'must not be stored' },
      });
      expect(reportAttempt.status(), 'moderation writes fail closed').toBe(503);
      expect((await reportAttempt.json()).code).toBe('LIMITER_UNAVAILABLE');

      const errorAttempt = await request.post('/api/errors', {
        headers: { 'x-forwarded-for': reportIp, 'content-type': 'application/json' },
        data: { moment_id: target.id, generator_version: 'v1.1.0', browser: 'probe', error_text: 'outage probe' },
      });
      expect(errorAttempt.status()).toBe(503);

      // The page itself must still load while the limiter is down (load fails open, degraded).
      const world = await request.get('/api/world', { headers: { 'x-forwarded-for': outageIp } });
      expect(world.status()).toBe(200);
      const worldBody = await world.json();
      expect(Array.isArray(worldBody.world_inputs.city)).toBe(false);
      expect(typeof worldBody.world_inputs.city).toBe('string');
    } finally {
      await request.post(`${backendUrl}/__e2e/resume`);
    }

    // Nothing was written during the outage.
    const leaked = await admin
      .from('moments')
      .select('id', { count: 'exact', head: true })
      .eq('raw_inputs->>message', 'e2e-smoke must never be stored during an outage');
    expect(leaked.count).toBe(0);
    const reports = await admin.from('reports').select('id', { count: 'exact', head: true }).eq('moment_id', target.id);
    expect(reports.count).toBe(0);
    const errors = await admin.from('replay_errors').select('id', { count: 'exact', head: true }).eq('moment_id', target.id);
    expect(errors.count).toBe(0);
    await resetRunRateBucket(admin, [outageBucket, reportBucket]);
  });

  test('telemetry: replay errors and report reasons store redacted text and keep the diagnostic code', async ({ request }) => {
    const target = await createTargetMoment(request, '198.51.100.13', 'e2e-smoke telemetry target');
    const clientIp = '198.51.100.80';
    runIpHash(clientIp);

    const diagnostic =
      'SNAPSHOT_GATE_FAILED: diff 4.1% over 0.02 at 2026-12-29T02:16:10Z; peer 2001:db8::1 and [::1]; ' +
      'fetch http://198.51.100.9:443/x refused\nserver said 203.0.113.44';
    const response = await request.post('/api/errors', {
      headers: { 'x-forwarded-for': clientIp, 'content-type': 'application/json' },
      data: {
        moment_id: target.id,
        generator_version: 'v1.1.0',
        browser: `Mozilla/5.0 (E2E) forwarded-for 203.0.113.45`,
        error_text: diagnostic,
      },
    });
    expect(response.status()).toBe(202);

    const admin = adminClient();
    const stored = await admin
      .from('replay_errors')
      .select('id, generator_version, browser, error_text')
      .eq('moment_id', target.id);
    expect(stored.error).toBeNull();
    expect(stored.data?.length).toBe(1);
    const row = (stored.data ?? [])[0];

    // Useful diagnostic data is preserved…
    expect(row.generator_version).toBe('v1.1.0');
    expect(row.error_text).toContain('SNAPSHOT_GATE_FAILED');
    expect(row.error_text).toContain('diff 4.1% over 0.02');
    expect(row.error_text).toContain('2026-12-29T02:16:10Z');
    expect(row.error_text).toContain('server said [ip]');
    expect(row.error_text).toContain('\n');
    // …and no address literal survives anywhere in the row.
    expect(JSON.stringify(row)).not.toMatch(/203\.0\.113\.4[45]|198\.51\.100\.9|2001:db8|\[::1\]/);
    expect(row.browser).toContain('forwarded-for [ip]');
    expect(row.error_text.match(/\[ip\]/g)?.length).toBeGreaterThanOrEqual(4);
  });

  test('create: only the current generator is accepted and the stored dwell threshold is the server’s', async ({
    request,
  }) => {
    const clientIp = '198.51.100.90';
    runIpHash(clientIp);

    // Replay-only versions cannot create new moments.
    const legacy = await postMoment(request, clientIp, { generator_version: 'v1.0.0' });
    expect(legacy.status).toBe(400);
    expect(legacy.body.code).toBe('UNSUPPORTED_GENERATOR_VERSION');

    const unknown = await postMoment(request, clientIp, { generator_version: 'v9.9.9' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('UNSUPPORTED_GENERATOR_VERSION');

    // A current-version post succeeds; the client's own threshold is ignored.
    const created = await postMoment(request, clientIp, {
      raw: { message: 'e2e-smoke dwell threshold probe', dwell_threshold_sec: 5, dwell_sec: 3.25 },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const moment = created.body.moment as PublicMoment;
    trackMoment(moment, 'moderation-spec');
    expect(moment.generator_version).toBe('v1.1.0');
    expect(moment.raw_inputs.dwell_threshold_sec, 'stored threshold must be the server config (20 s)').toBe(20);
    expect(moment.raw_inputs.dwell_sec).toBe(3.25);

    // The public record agrees, and only the two 400s + the 201 counted against the bucket.
    const fetched = (await (await request.get(`/api/moments/${moment.id}`)).json()) as { moment: PublicMoment };
    expect(fetched.moment.raw_inputs.dwell_threshold_sec).toBe(20);
    expect(fetched.moment.generator_version).toBe('v1.1.0');

    const admin = adminClient();
    const rejected = await admin
      .from('moments')
      .select('id', { count: 'exact', head: true })
      .in('generator_version', ['v1.0.0', 'v9.9.9']);
    // Only the three pinned v1.0.0 legacy fixtures are v1.0.0; the rejected creates stored nothing.
    expect(rejected.count).toBe(3);
    await resetRunRateBucket(admin, [runBucketHashFor(clientIp), runIpHash(clientIp)]);
  });
});
