#!/usr/bin/env node
// Moment — the 100-concurrent-visitor load test (PLAN Q8: "load test at 100 concurrent visitors on
// the live URL. p95 first frame under 3 s, no errors").
//
//   node scripts/load-test.mjs                       # defaults to https://moment.quez.tech
//   TARGET_URL=http://localhost:3000 node scripts/load-test.mjs
//
// Three tests, all against the real site with the real production rate limits in place — there is
// no bypass header, no allowlist and no lowered cap; the 60 loads/min per IP-hash budget is the
// one a visitor meets:
//
//   A. 100 concurrent visitors — each visitor fetches `/`, `/vendor/p5.min.js`, `/vendor/Tone.js`
//      and `/board` at the same time (400 concurrent HTTP requests). Gate: p95 < 3000 ms, 0 errors.
//   B. 10 concurrent real browser contexts (headless Chromium) opening `/` — wall clock to the
//      vinyl loader and to the first rendered canvas frame (`window.__MOMENT_DEBUG__`), with every
//      console error, page error and failed request counted. Gate: p95 < 3000 ms, 0 errors.
//   C. 45 concurrent `GET /api/world` calls from this one IP (the first frame's data source), then
//      extra calls until the 60/min budget trips: the 429 must arrive with `Retry-After` and a
//      `RATE_LIMITED` body. Gate: 0 errors and p95 < 3000 ms for the 45, and a real 429 after them.
//
// Test order matters: A (no rate limit) → B (10 page loads, each one `/api/world`) → C (45 more).
// 55 of the 60/min budget is consumed on purpose, so the overflow probe trips the limit after ~5
// more calls. The probe keeps sending in batches until it sees a 429, because the rolling window
// may have expired some of B's calls by the time C finishes.
//
// Exits 1 if any gate fails.

import { chromium } from '@playwright/test';

const TARGET_URL = (process.env.TARGET_URL ?? 'https://moment.quez.tech').replace(/\/+$/, '');
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY ?? 100) || 100;
const BROWSER_CONTEXTS = Number(process.env.LOAD_BROWSER_CONTEXTS ?? 10) || 10;
const API_CONCURRENCY = Number(process.env.LOAD_API_CONCURRENCY ?? 45) || 45;

/** The gates from PLAN Q8. */
const MAX_P95_MS = 3000;
const MAX_ERRORS = 0;

/** 100 page loads per minute per IP hash, so the overflow probe must not run forever. */
const OVERFLOW_BATCH = 10;
const OVERFLOW_MAX_CALLS = 200;

const PAGE_ASSETS = [
  { name: 'GET /', path: '/' },
  { name: 'GET /vendor/p5.min.js', path: '/vendor/p5.min.js' },
  { name: 'GET /vendor/Tone.js', path: '/vendor/Tone.js' },
  { name: 'GET /board', path: '/board' },
];

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    n: sorted.length,
    min: sorted[0] ?? 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] ?? 0,
    mean: sorted.length ? sorted.reduce((total, value) => total + value, 0) / sorted.length : 0,
  };
}

function ms(value) {
  return `${value.toFixed(0)} ms`;
}

function row(label, stats, width = 22) {
  return [
    `  ${label.padEnd(width)}`,
    `n=${String(stats.n).padStart(4)}`,
    `p50=${ms(stats.p50).padStart(8)}`,
    `p95=${ms(stats.p95).padStart(8)}`,
    `p99=${ms(stats.p99).padStart(8)}`,
    `max=${ms(stats.max).padStart(8)}`,
    `mean=${ms(stats.mean).padStart(8)}`,
  ].join('  ');
}

function expect(condition, label) {
  return { condition, label };
}

async function timedFetch(url) {
  const started = performance.now();
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      headers: { 'user-agent': 'moment-load-test/1' },
    });
    const body = await response.arrayBuffer();
    return {
      url,
      status: response.status,
      ok: response.ok,
      bytes: body.byteLength,
      ms: performance.now() - started,
      error: response.ok ? null : `HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      url,
      status: 0,
      ok: false,
      bytes: 0,
      ms: performance.now() - started,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }
}

// ------------------------------------------------------------------------------------------------
// Test A — 100 concurrent visitors, page + vendor assets + /board
// ------------------------------------------------------------------------------------------------
async function testA() {
  console.log('');
  console.log(
    `TEST A — ${CONCURRENCY} concurrent visitors x (${PAGE_ASSETS.map((asset) => asset.path).join(', ')}) = ${CONCURRENCY * PAGE_ASSETS.length} concurrent requests`,
  );

  const jobs = [];
  for (let visitor = 0; visitor < CONCURRENCY; visitor += 1) {
    for (const asset of PAGE_ASSETS) jobs.push({ ...asset, url: `${TARGET_URL}${asset.path}` });
  }

  const startedAt = performance.now();
  const results = await Promise.all(jobs.map((job) => timedFetch(job.url)));
  const wallMs = performance.now() - startedAt;

  const perAsset = new Map();
  for (const asset of PAGE_ASSETS) perAsset.set(asset.name, { latencies: [], errors: [] });
  for (let i = 0; i < results.length; i += 1) {
    const result = results[i];
    const bucket = perAsset.get(jobs[i].name);
    bucket.latencies.push(result.ms);
    if (!result.ok) bucket.errors.push({ url: result.url, status: result.status, error: result.error });
  }

  const allLatencies = results.map((result) => result.ms);
  const errors = results.filter((result) => !result.ok);
  const totalBytes = results.reduce((total, result) => total + result.bytes, 0);

  for (const [name, bucket] of perAsset) {
    const stats = summarize(bucket.latencies);
    const line = row(name, stats);
    console.log(`${line}  errors=${bucket.errors.length}`);
  }
  const overall = summarize(allLatencies);
  console.log(row('ALL REQUESTS', overall));
  console.log(
    `  wall clock ${ms(wallMs)} for ${results.length} concurrent requests, ${(totalBytes / 1024 / 1024).toFixed(2)} MB received, ${errors.length} errors`,
  );
  for (const failure of errors.slice(0, 5)) console.log(`  ! ${failure.url}: ${failure.error}`);

  const checks = [
    expect(overall.p95 < MAX_P95_MS, `p95 ${ms(overall.p95)} < ${MAX_P95_MS} ms`),
    expect(errors.length <= MAX_ERRORS, `errors ${errors.length} == ${MAX_ERRORS}`),
  ];
  return { name: 'A', checks, stats: overall, errors: errors.length };
}

// ------------------------------------------------------------------------------------------------
// Test B — 10 concurrent real browser contexts, first frame
// ------------------------------------------------------------------------------------------------
async function testB() {
  console.log('');
  console.log(`TEST B — ${BROWSER_CONTEXTS} concurrent headless Chromium contexts loading ${TARGET_URL}/`);

  const browser = await chromium.launch({ headless: true });
  const perContext = [];

  const runOne = async (index) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    const badResponses = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('requestfailed', (request) => {
      failedRequests.push(`${request.failure()?.errorText ?? 'failed'} ${request.url()}`);
    });
    page.on('response', (response) => {
      if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`);
    });

    const entry = { index, loaderMs: null, firstFrameMs: null, error: null };
    try {
      const startedAt = performance.now();
      await page.goto(`${TARGET_URL}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('.vinyl-svg', { state: 'visible', timeout: 30_000 });
      entry.loaderMs = performance.now() - startedAt;
      await page.waitForFunction(() => Boolean(window.__MOMENT_DEBUG__), null, { timeout: 30_000 });
      entry.firstFrameMs = performance.now() - startedAt;
    } catch (error) {
      entry.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }

    entry.consoleErrors = consoleErrors;
    entry.pageErrors = pageErrors;
    entry.failedRequests = failedRequests;
    entry.badResponses = badResponses;
    await context.close().catch(() => {});
    return entry;
  };

  try {
    const entries = await Promise.all(
      Array.from({ length: BROWSER_CONTEXTS }, (_, index) => runOne(index)),
    );
    perContext.push(...entries);
  } finally {
    await browser.close().catch(() => {});
  }

  const loaderLatencies = perContext.map((entry) => entry.loaderMs).filter((value) => value !== null);
  const frameLatencies = perContext.map((entry) => entry.firstFrameMs).filter((value) => value !== null);

  const problems = [];
  for (const entry of perContext) {
    if (entry.error) problems.push(`context ${entry.index + 1}: ${entry.error}`);
    for (const text of entry.consoleErrors) problems.push(`context ${entry.index + 1} console: ${text}`);
    for (const text of entry.pageErrors) problems.push(`context ${entry.index + 1} pageerror: ${text}`);
    for (const text of entry.failedRequests) problems.push(`context ${entry.index + 1} requestfailed: ${text}`);
    // A 4xx/5xx that is not a deliberate 404 page is a failure of the load itself.
    for (const text of entry.badResponses) problems.push(`context ${entry.index + 1} response: ${text}`);
  }

  const loaderStats = summarize(loaderLatencies);
  const frameStats = summarize(frameLatencies);
  console.log(row('vinyl loader', loaderStats));
  console.log(row('first canvas frame', frameStats));
  console.log(`  errors=${problems.length} (console, page, request failures and 4xx/5xx responses)`);
  for (const problem of problems.slice(0, 8)) console.log(`  ! ${problem}`);

  const checks = [
    expect(
      loaderLatencies.length === BROWSER_CONTEXTS && frameLatencies.length === BROWSER_CONTEXTS,
      `all ${BROWSER_CONTEXTS} contexts reached the loader (${loaderLatencies.length}) and the first frame (${frameLatencies.length})`,
    ),
    expect(frameStats.p95 < MAX_P95_MS, `first-frame p95 ${ms(frameStats.p95)} < ${MAX_P95_MS} ms`),
    expect(problems.length <= MAX_ERRORS, `errors ${problems.length} == ${MAX_ERRORS}`),
  ];
  return { name: 'B', checks, stats: frameStats, errors: problems.length };
}

// ------------------------------------------------------------------------------------------------
// Test C — 45 concurrent /api/world calls, then prove the 60/min limit still answers 429
// ------------------------------------------------------------------------------------------------
async function testC() {
  console.log('');
  console.log(`TEST C — ${API_CONCURRENCY} concurrent GET /api/world (one IP, real 60/min per-IP-hash limit)`);

  const startedAt = performance.now();
  const results = await Promise.all(
    Array.from({ length: API_CONCURRENCY }, () => timedFetch(`${TARGET_URL}/api/world`)),
  );
  const wallMs = performance.now() - startedAt;

  const latencies = results.map((result) => result.ms);
  const errors = results.filter((result) => !result.ok);
  const stats = summarize(latencies);
  console.log(row('GET /api/world', stats));
  console.log(
    `  wall clock ${ms(wallMs)} for ${results.length} concurrent calls, statuses ${JSON.stringify(countStatuses(results))}, ${errors.length} errors`,
  );
  for (const failure of errors.slice(0, 5)) console.log(`  ! ${failure.url}: ${failure.error}`);

  // Overflow probe: keep calling until the real limit answers 429.
  let overflowSent = 0;
  let rateLimited = null;
  while (overflowSent < OVERFLOW_MAX_CALLS && rateLimited === null) {
    const batch = Math.min(OVERFLOW_BATCH, OVERFLOW_MAX_CALLS - overflowSent);
    const probes = await Promise.all(
      Array.from({ length: batch }, () => {
        overflowSent += 1;
        return fetch(`${TARGET_URL}/api/world`, {
          redirect: 'follow',
          headers: { 'user-agent': 'moment-load-test/1' },
        }).then(async (response) => ({
          status: response.status,
          retryAfter: response.headers.get('retry-after'),
          body: await response.json().catch(() => null),
        }));
      }),
    );
    const hit = probes.find((probe) => probe.status === 429);
    if (hit) rateLimited = { ...hit, sentSoFar: overflowSent };
    const serverErrors = probes.filter((probe) => probe.status >= 500);
    if (serverErrors.length > 0) {
      console.log(`  ! the overflow probe received ${serverErrors.length} 5xx responses`);
      break;
    }
  }

  if (rateLimited) {
    console.log(
      `  rate-limit proof: HTTP ${rateLimited.status} after ${rateLimited.sentSoFar} extra calls — Retry-After=${rateLimited.retryAfter ?? 'missing'}s, body code ${rateLimited.body?.code ?? 'missing'}`,
    );
  } else {
    console.log(
      `  rate-limit proof: FAILED — ${overflowSent} extra calls in the same minute never produced a 429`,
    );
  }

  const checks = [
    expect(stats.p95 < MAX_P95_MS, `p95 ${ms(stats.p95)} < ${MAX_P95_MS} ms`),
    expect(errors.length <= MAX_ERRORS, `errors ${errors.length} == ${MAX_ERRORS}`),
    expect(
      rateLimited !== null && rateLimited.status === 429,
      'exceeding 60 loads/min from one IP answers HTTP 429',
    ),
    expect(
      rateLimited?.body?.code === 'RATE_LIMITED' && Boolean(rateLimited?.retryAfter),
      'the 429 carries a RATE_LIMITED body and a Retry-After header',
    ),
  ];
  return { name: 'C', checks, stats, errors: errors.length, rateLimited };
}

function countStatuses(results) {
  const counts = {};
  for (const result of results) counts[result.status] = (counts[result.status] ?? 0) + 1;
  return counts;
}

async function main() {
  console.log(`Moment load test — ${TARGET_URL}`);
  console.log(
    `node ${process.version} — ${new Date().toISOString()} — gates: p95 < ${MAX_P95_MS} ms and ${MAX_ERRORS} errors`,
  );

  const results = [];
  for (const run of [testA, testB, testC]) {
    try {
      results.push(await run());
    } catch (error) {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      console.log(`  ! the test itself failed: ${message}`);
      results.push({
        name: run.name.replace('test', ''),
        checks: [expect(false, `the test threw: ${message}`)],
        stats: null,
        errors: 1,
      });
    }
  }

  console.log('');
  console.log('SUMMARY');
  let failed = 0;
  for (const result of results) {
    const ok = result.checks.every((check) => check.condition);
    if (!ok) failed += 1;
    console.log(`  Test ${result.name}: ${ok ? 'PASS' : 'FAIL'} — ${result.checks.map((check) => check.label).join('; ')}`);
  }
  console.log(`OVERALL: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length - failed}/${results.length} tests)`);
  process.exitCode = failed === 0 ? 0 : 1;
}

await main();
