// Moment — contracts that must hold across modules: creation version + server-owned threshold,
// the pinned v1.0.0 records still deriving their stored identity, and moderation free-text
// redaction. Pure Node, no network, no database.
//
// Run: npm run test:unit   (node --test tests/*.test.mjs)

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getGenerationConfig,
  getGenerator,
  hasGenerator,
  isCurrentGenerator,
  LATEST_GENERATOR_VERSION,
} from '../src/engine/registry.js';
import { DEFAULT_DWELL_THRESHOLD_SEC } from '../src/engine/sound-v2.js';
import { sanitizeDeviceType, versionInputFields } from '../src/lib/generation-inputs.ts';
import {
  redactIpAddresses,
  REPORT_DEFAULT_REASON,
  REPORT_REASON_MAX_CHARS,
  sanitizeReportReason,
} from '../src/lib/moderation-text.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEGACY_DIR = join(ROOT, 'tests', 'fixtures', 'legacy-v1');

// ---------------------------------------------------------------------------
// 1. Creation: current generator only
// ---------------------------------------------------------------------------

test('create: only the current generator version may create a new moment', () => {
  assert.equal(LATEST_GENERATOR_VERSION, 'v1.1.0');
  assert.equal(isCurrentGenerator('v1.1.0'), true);
  assert.equal(isCurrentGenerator(LATEST_GENERATOR_VERSION), true);

  // v1.0.0 remains REPLAYABLE (hasGenerator) but is not a creation target.
  assert.equal(hasGenerator('v1.0.0'), true);
  assert.equal(isCurrentGenerator('v1.0.0'), false);

  // Unknown / malformed values never pass.
  for (const value of ['v1.0.1', 'v1.2.0', 'v2.0.0', '', 'v1.1.0 ', null, undefined, 1]) {
    assert.equal(isCurrentGenerator(value), false, `must reject create version ${String(value)}`);
  }
});

// ---------------------------------------------------------------------------
// 2. Creation: the stored dwell threshold is the version's server configuration
// ---------------------------------------------------------------------------

test('create: dwell threshold comes from the version config, never from the request', () => {
  assert.equal(DEFAULT_DWELL_THRESHOLD_SEC, 20);
  const current = getGenerationConfig('v1.1.0');
  assert.equal(current.dwellThresholdSec, DEFAULT_DWELL_THRESHOLD_SEC);
  assert.equal(current.deviceTypeInput, true);

  // A client that tries to lower its own drum gate is ignored; its real observations survive.
  const fields = versionInputFields(
    { dwell_threshold_sec: 5, dwell_sec: 3.5, device_type: 'Mobile' },
    'v1.1.0',
  );
  assert.deepEqual(fields, {
    device_type: 'mobile',
    dwell_threshold_sec: 20,
    dwell_sec: 3.5,
  });

  // Missing / hostile values: threshold still the config value, dwell_sec bounded and finite.
  const hostile = versionInputFields({ dwell_threshold_sec: -100, dwell_sec: '1e9', device_type: 'toaster' }, 'v1.1.0');
  assert.equal(hostile.dwell_threshold_sec, 20);
  assert.equal(hostile.dwell_sec, 86400);
  assert.equal(hostile.device_type, 'desktop');

  // v1.0.0 has no dwell gate and no device input in its stored shape.
  assert.equal(getGenerationConfig('v1.0.0').dwellThresholdSec, null);
  assert.deepEqual(versionInputFields({ dwell_threshold_sec: 5, dwell_sec: 9, device_type: 'mobile' }, 'v1.0.0'), {});

  // An unknown version is an error, not a silent default.
  assert.throws(() => getGenerationConfig('v9.9.9'), /Unknown generator version/);
  assert.throws(() => versionInputFields({}, 'v9.9.9'), /Unknown generator version/);

  assert.equal(sanitizeDeviceType('Tablet'), 'tablet');
  assert.equal(sanitizeDeviceType(undefined), 'desktop');
});

// ---------------------------------------------------------------------------
// 3. Replay: pinned v1.0.0 records keep their stored identity and snapshots
// ---------------------------------------------------------------------------

function readLegacyFixtures() {
  const ids = readdirSync(LEGACY_DIR).sort();
  assert.equal(ids.length, 3, 'expected the three pinned v1.0.0 records');
  return ids.map((id) => JSON.parse(readFileSync(join(LEGACY_DIR, id, 'record.json'), 'utf8')));
}

test('replay: the three pinned v1.0.0 records still derive their stored seed and palette hash', () => {
  const records = readLegacyFixtures();
  assert.deepEqual(
    records.map((r) => r.seq).sort((a, b) => a - b),
    [33, 35, 40],
  );

  for (const record of records) {
    assert.equal(record.generator_version, 'v1.0.0', `${record.id} must stay pinned to v1.0.0`);
    assert.equal(hasGenerator(record.generator_version), true);

    const generator = getGenerator(record.generator_version);
    const recipe = generator.buildRecipe(record.raw_inputs);
    assert.equal(recipe.seed, record.seed, `${record.id}: seed drifted`);
    assert.equal(recipe.paletteHash, record.palette_hash, `${record.id}: palette hash drifted`);
    // A v1.0.0 record has no v1.1.0 sound/device inputs in its stored raw_inputs.
    assert.equal('device_type' in record.raw_inputs, false);
    assert.equal('dwell_threshold_sec' in record.raw_inputs, false);
  }
});

test('replay: the pinned legacy snapshot and thumbnail bytes match their recorded checksums', () => {
  for (const record of readLegacyFixtures()) {
    for (const [name, expected] of [
      [record.fixture.snapshot, record.fixture.snapshot_sha256],
      [record.fixture.thumbnail, record.fixture.thumbnail_sha256],
    ]) {
      const bytes = readFileSync(join(LEGACY_DIR, record.id, name));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, `${record.id}/${name} drifted`);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Moderation free text: no raw IPs in `reports.reason` or telemetry fields
// ---------------------------------------------------------------------------

test('report reason: IP literals are redacted, the rest of the reason and the 140 cap survive', () => {
  assert.equal(sanitizeReportReason('spam from 203.0.113.7'), 'spam from [ip]');
  assert.equal(sanitizeReportReason('abuse via 2001:db8::1 and [::1]'), 'abuse via [ip] and [ip]');
  assert.equal(sanitizeReportReason('  hateful\t\nspam  '), 'hateful spam');
  assert.equal(sanitizeReportReason(''), REPORT_DEFAULT_REASON);
  assert.equal(sanitizeReportReason(undefined), REPORT_DEFAULT_REASON);
  assert.equal(sanitizeReportReason(42), REPORT_DEFAULT_REASON);
  assert.equal(REPORT_DEFAULT_REASON, 'inappropriate');

  const long = 'x'.repeat(REPORT_REASON_MAX_CHARS + 20);
  assert.equal([...sanitizeReportReason(long)].length, REPORT_REASON_MAX_CHARS);

  // Redaction happens before the cap: an address near the cut cannot leave fragments behind.
  const tail = `${'y'.repeat(REPORT_REASON_MAX_CHARS)} 198.51.100.77`;
  const redactedTail = sanitizeReportReason(tail);
  assert.equal(/198\.51\.100\.77|198\.51|100\.77/.test(redactedTail), false);
  assert.equal(redactedTail, 'y'.repeat(REPORT_REASON_MAX_CHARS));

  assert.equal(redactIpAddresses('no addresses here: v1.0.0, 12:34:56'), 'no addresses here: v1.0.0, 12:34:56');
});
