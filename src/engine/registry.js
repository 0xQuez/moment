// Moment — generator registry.
//
// Posted moments keep the generator version they were created with, so old records are always
// replayed by the code that made them. New versions are added here; existing entries never move.
// Out-of-scope: a version string that is not listed throws rather than silently rendering with
// the wrong generator (a wrong render on replay is the bug class we refuse).
//
// v1.0.0 stays registered: three moments were posted with it before the sound revision and replay
// with gen-v1.js and the cathedral score. New moments are created with v1.1.0 (vinyl-bar sound).

import * as genV1 from './gen-v1.js';
import * as genV1_1 from './gen-v1.1.js';
import { DEFAULT_DWELL_THRESHOLD_SEC } from './sound-v2.js';

export const LATEST_GENERATOR_VERSION = 'v1.1.0';

const GENERATORS = Object.freeze({
  'v1.0.0': genV1,
  'v1.1.0': genV1_1,
});

/**
 * Server-side creation configuration per generator version. Anything a new record must take from
 * the server rather than from the request lives here, keyed by the version being created:
 *
 *   - `dwellThresholdSec`: the drum gate the version's score waits for, or `null` when the
 *     version has no dwell gate (v1.0.0). The POST route writes this value into the frozen
 *     `raw_inputs`; a client-supplied threshold is ignored.
 *   - `deviceTypeInput`: whether `device_type` is part of the version's stored inputs.
 *
 * Only the current version (`LATEST_GENERATOR_VERSION`) can be used for new moments; older
 * entries exist so the configuration of an already-posted record is still defined.
 */
const GENERATION_CONFIG = Object.freeze({
  'v1.0.0': Object.freeze({ dwellThresholdSec: null, deviceTypeInput: false }),
  'v1.1.0': Object.freeze({ dwellThresholdSec: DEFAULT_DWELL_THRESHOLD_SEC, deviceTypeInput: true }),
});

/** Creation configuration for a version. Unknown versions throw, like `getGenerator`. */
export function getGenerationConfig(version) {
  const config = Object.prototype.hasOwnProperty.call(GENERATION_CONFIG, version)
    ? GENERATION_CONFIG[version]
    : null;
  if (!config) {
    throw new Error(`Unknown generator version: ${String(version)}`);
  }
  return config;
}

/** True only for the one version new moments may be created with. */
export function isCurrentGenerator(version) {
  return version === LATEST_GENERATOR_VERSION && hasGenerator(version);
}

/** @param {string} version generator version stored on the moment */
export function getGenerator(version) {
  const generator = GENERATORS[version];
  if (!generator) {
    throw new Error(`Unknown generator version: ${String(version)}`);
  }
  return generator;
}

/** True when this build can replay `version`. */
export function hasGenerator(version) {
  return Object.prototype.hasOwnProperty.call(GENERATORS, version);
}

/** Every version this build can render, oldest first. */
export function listGenerators() {
  return Object.keys(GENERATORS);
}
