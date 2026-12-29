#!/usr/bin/env node
// Moment — nightly replay check (PLAN "Snapshot compare pass threshold for the nightly job:
// mean absolute pixel difference under 2% AND palette hash match"; design-spec §7 QA gate).
//
// Runs the promise the site makes about posted moments: a moment that was frozen months ago still
// renders, from its stored record alone, to the same palette and the same pixels as the snapshot
// the visitor was shown. GitHub Actions runs this every night at 06:00 UTC
// (`.github/workflows/nightly-replay.yml`, plus `workflow_dispatch`), and it runs anywhere Node 22
// and a Playwright Chromium exist:
//
//   TARGET_URL=https://moment.quez.tech node scripts/nightly-replay-check.mjs
//
// For up to 10 posted moments from `GET {TARGET_URL}/api/moments?limit=10` it:
//   1. opens `{TARGET_URL}/m/{id}?verifySnapshot=1` in headless Chromium and waits for
//      `window.__MOMENT_REPLAY_READY__` (the page painted the stored frame at `snapshot_t`),
//   2. captures the 800x1000 canvas as a PNG buffer (`canvas.toDataURL('image/png')`),
//   3. downloads `moment.snapshot_url` (the stored WebP/PNG the visitor sees),
//   4. compares `replay.paletteHash === moment.palette_hash`,
//   5. computes the mean absolute RGB difference across all 800x1000 pixels (0..100%): the stored
//      snapshot is lossy WebP (quality 0.94), so the pass mark is `< 2.0%`, not equality.
//
// The pixel arithmetic runs in the browser because that is where the pixels already are: Node has
// no image decoder, and the page is the same Chromium that painted the canvas. The formula is the
// one in `src/lib/snapshot-gate.ts` (mean |ΔR|,|ΔG|,|ΔB| over every pixel, divided by 3 x 255), so
// the nightly number and the number the browser gate enforces can be compared directly.
//
// Exits `1` when any sampled moment fails — or when the sample is empty (a site with zero posted
// moments is not a passing replay check).

import { chromium } from '@playwright/test';

const TARGET_URL = (process.env.TARGET_URL ?? 'https://moment.quez.tech').replace(/\/+$/, '');
const SAMPLE_LIMIT = Number(process.env.SAMPLE_LIMIT ?? 10) || 10;
const NAV_TIMEOUT_MS = Number(process.env.NAV_TIMEOUT_MS ?? 60_000) || 60_000;
const READY_TIMEOUT_MS = Number(process.env.READY_TIMEOUT_MS ?? 45_000) || 45_000;
/** The pass mark from PLAN.md: mean absolute pixel difference under 2%. */
const MAX_DIFF_PCT = 2.0;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function kb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function truncate(text, width) {
  const value = String(text ?? '');
  return value.length <= width ? value : `${value.slice(0, width - 1)}…`;
}

function pad(value, width, right = false) {
  const text = String(value ?? '');
  return right ? text.padStart(width) : text.padEnd(width);
}

/** A plain-language reason for a failure that is not just "the numbers differed". */
function describe(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

async function fetchMoments() {
  const url = `${TARGET_URL}/api/moments?limit=${SAMPLE_LIMIT}`;
  const response = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'follow' });
  if (!response.ok) throw new Error(`GET ${url} answered HTTP ${response.status}`);
  const body = await response.json();
  const moments = Array.isArray(body?.moments) ? body.moments : null;
  if (!moments) throw new Error(`GET ${url} did not return a moments array`);
  return moments.slice(0, SAMPLE_LIMIT);
}

/** Check one posted moment. Never throws: a failure is a row with `ok: false` and `error`. */
async function checkMoment(context, moment, index) {
  const row = {
    index,
    id: moment.id,
    seq: moment.seq,
    stamp: moment.stamp,
    version: moment.generator_version,
    paletteHashMatch: false,
    meanAbsPixelDiffPct: null,
    canvasBytes: 0,
    snapshotBytes: 0,
    canvasSize: null,
    snapshotSize: null,
    error: null,
    ok: false,
  };

  const page = await context.newPage();
  try {
    await page.goto(`${TARGET_URL}/m/${encodeURIComponent(moment.id)}?verifySnapshot=1`, {
      waitUntil: 'domcontentloaded',
      timeout: NAV_TIMEOUT_MS,
    });

    // The page publishes this once `renderFrame` has painted the stored frame at `snapshot_t`.
    await page.waitForFunction(
      () => Boolean(window.__MOMENT_REPLAY_READY__),
      null,
      { timeout: READY_TIMEOUT_MS },
    );

    const observed = await page.evaluate(() => {
      const ready = window.__MOMENT_REPLAY_READY__;

      // 1. the 800x1000 canvas, as a PNG buffer (base64, exact backing-buffer pixels).
      const canvas = document.querySelector('.replay-canvas canvas');
      if (!canvas) throw new Error('the replay canvas is missing');
      if (canvas.width !== 800 || canvas.height !== 1000) {
        throw new Error(`the replay canvas is ${canvas.width}x${canvas.height}, expected 800x1000`);
      }
      const pngBase64 = canvas.toDataURL('image/png').split(',')[1] ?? '';

      return { ready, pngBase64, width: canvas.width, height: canvas.height };
    });

    // 2. the stored snapshot, downloaded from Storage (the image the visitor is shown).
    const snapshotResponse = await fetch(moment.snapshot_url, { redirect: 'follow' });
    if (!snapshotResponse.ok) {
      throw new Error(`the stored snapshot answered HTTP ${snapshotResponse.status}`);
    }
    const snapshot = Buffer.from(await snapshotResponse.arrayBuffer());
    const canvasPng = Buffer.from(observed.pngBase64, 'base64');

    if (!canvasPng.subarray(0, 8).equals(PNG_MAGIC)) throw new Error('the captured canvas is not a PNG');
    if (canvasPng.length === 0) throw new Error('the captured canvas PNG is empty');
    if (snapshot.length === 0) throw new Error('the stored snapshot is empty');

    row.canvasBytes = canvasPng.length;
    row.snapshotBytes = snapshot.length;
    row.canvasSize = `${observed.width}x${observed.height}`;

    // 3. the stored snapshot's own geometry + the pixel diff, measured against the canvas we just
    //    captured (the frame is held at `snapshot_t` in verify mode, so the two agree).
    const measured = await page.evaluate(async (url) => {
      const canvas = document.querySelector('.replay-canvas canvas');
      const rendered = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;

      const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
      if (!response.ok) throw new Error(`the stored snapshot could not be loaded (${response.status})`);
      const bitmap = await createImageBitmap(await response.blob());

      const stored = document.createElement('canvas');
      stored.width = canvas.width;
      stored.height = canvas.height;
      const storedCtx = stored.getContext('2d');
      storedCtx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const storedData = storedCtx.getImageData(0, 0, canvas.width, canvas.height).data;

      // meanAbsDiffNormalized (src/lib/snapshot-gate.ts): alpha ignored, 0 = identical.
      let sum = 0;
      let channels = 0;
      for (let i = 0; i + 3 < rendered.length; i += 4) {
        sum += Math.abs(rendered[i] - storedData[i]);
        sum += Math.abs(rendered[i + 1] - storedData[i + 1]);
        sum += Math.abs(rendered[i + 2] - storedData[i + 2]);
        channels += 3;
      }
      const width = bitmap.width;
      const height = bitmap.height;
      if (typeof bitmap.close === 'function') bitmap.close();
      return { diff: sum / (channels * 255), storedWidth: width, storedHeight: height };
    }, moment.snapshot_url);

    row.snapshotSize = `${measured.storedWidth}x${measured.storedHeight}`;
    row.meanAbsPixelDiffPct = measured.diff * 100;
    row.paletteHashMatch = observed.ready?.paletteHash === moment.palette_hash;

    // Identity is checked, not assumed: a replay that paints a different moment is a failure even
    // if the pixels happen to be close.
    const reasons = [];
    if (observed.ready?.id !== moment.id) reasons.push(`replay id ${observed.ready?.id} != ${moment.id}`);
    if (observed.ready?.seed !== moment.seed) reasons.push('replay seed does not match the record');
    if (observed.ready?.snapshot_t !== moment.raw_inputs?.snapshot_t) {
      reasons.push(`replay snapshot_t ${observed.ready?.snapshot_t} != ${moment.raw_inputs?.snapshot_t}`);
    }
    if (!row.paletteHashMatch) {
      reasons.push(`palette hash ${String(observed.ready?.paletteHash).slice(0, 12)}… != ${String(moment.palette_hash).slice(0, 12)}…`);
    }
    if (!(row.meanAbsPixelDiffPct < MAX_DIFF_PCT)) {
      reasons.push(`pixel diff ${row.meanAbsPixelDiffPct.toFixed(3)}% is not under ${MAX_DIFF_PCT}%`);
    }
    if (measured.storedWidth !== observed.width || measured.storedHeight !== observed.height) {
      reasons.push(`stored snapshot is ${measured.storedWidth}x${measured.storedHeight}, not 800x1000`);
    }

    if (reasons.length > 0) row.error = reasons.join('; ');
    row.ok = reasons.length === 0;
  } catch (error) {
    row.error = describe(error);
  } finally {
    await page.close().catch(() => {});
  }

  return row;
}

function printTable(rows, momentsCount) {
  const header = [
    pad('#', 3, true),
    pad('seq', 5, true),
    pad('moment', 34),
    pad('gen', 7),
    pad('palette', 8),
    pad('diff %', 9, true),
    pad('canvas PNG', 12, true),
    pad('saved img', 12, true),
    pad('frame', 10),
    'result',
  ].join('  ');
  const rule = '-'.repeat(header.length);

  console.log('');
  console.log(`Nightly replay check — ${TARGET_URL}`);
  console.log(
    `Sampled ${momentsCount} posted moment${momentsCount === 1 ? '' : 's'} from GET /api/moments?limit=${SAMPLE_LIMIT}`,
  );
  console.log(
    `Gate: replay.paletteHash === moment.palette_hash AND meanAbsPixelDiffPct < ${MAX_DIFF_PCT.toFixed(1)}% (all 800x1000 pixels)`,
  );
  console.log(rule);
  console.log(header);
  console.log(rule);

  for (const row of rows) {
    console.log(
      [
        pad(row.index, 3, true),
        pad(row.seq ?? '-', 5, true),
        pad(truncate(row.stamp ?? row.id, 34), 34),
        pad(row.version ?? '-', 7),
        pad(row.paletteHashMatch ? 'match' : 'MISMATCH', 8),
        pad(row.meanAbsPixelDiffPct === null ? 'n/a' : row.meanAbsPixelDiffPct.toFixed(3), 9, true),
        pad(row.canvasBytes ? kb(row.canvasBytes) : 'n/a', 12, true),
        pad(row.snapshotBytes ? kb(row.snapshotBytes) : 'n/a', 12, true),
        pad(row.canvasSize ?? '-', 10),
        row.ok ? 'PASS' : 'FAIL',
      ].join('  '),
    );
  }

  console.log(rule);

  const failures = rows.filter((row) => !row.ok);
  for (const row of failures) {
    console.log(`  ! ${row.stamp ?? row.id} (${row.id}): ${row.error}`);
  }

  const passed = rows.length - failures.length;
  const diffs = rows.map((row) => row.meanAbsPixelDiffPct).filter((value) => typeof value === 'number');
  if (diffs.length > 0) {
    const worst = Math.max(...diffs);
    const mean = diffs.reduce((total, value) => total + value, 0) / diffs.length;
    console.log(`  worst mean absolute pixel diff ${worst.toFixed(3)}% — mean ${mean.toFixed(3)}% (gate ${MAX_DIFF_PCT.toFixed(1)}%)`);
  }
  console.log(`Summary: ${passed}/${rows.length} passed, ${failures.length} failed`);
}

async function main() {
  console.log(`Fetching up to ${SAMPLE_LIMIT} posted moments from ${TARGET_URL} …`);
  let moments;
  try {
    moments = await fetchMoments();
  } catch (error) {
    console.error(`Could not list moments: ${describe(error)}`);
    process.exitCode = 1;
    return;
  }

  if (moments.length === 0) {
    console.error(`FAIL: ${TARGET_URL} has no posted moments to verify — nothing was replayed.`);
    process.exitCode = 1;
    return;
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });
  const rows = [];
  try {
    for (const [i, moment] of moments.entries()) {
      process.stdout.write(`  [${i + 1}/${moments.length}] ${moment.stamp ?? moment.id} … `);
      const row = await checkMoment(context, moment, i + 1);
      rows.push(row);
      console.log(row.ok ? `PASS (${row.meanAbsPixelDiffPct.toFixed(3)}%)` : `FAIL (${row.error})`);
    }
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  printTable(rows, moments.length);
  const failed = rows.filter((row) => !row.ok).length;
  process.exitCode = failed === 0 ? 0 : 1;
}

await main();
