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

export const LATEST_GENERATOR_VERSION = 'v1.1.0';

const GENERATORS = Object.freeze({
  'v1.0.0': genV1,
  'v1.1.0': genV1_1,
});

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
