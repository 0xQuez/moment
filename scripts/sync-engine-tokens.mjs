#!/usr/bin/env node
// Regenerates src/engine/tokens-v1.js — the engine's frozen copy of the design tokens that
// gen-v1.js consumes — from docs/design-tokens.json. The engine must not read the live UI tokens
// file at runtime: v1.0.0 art is frozen once the first moment is posted, so its numbers live
// inside the engine. `npm run test:unit` fails if this copy drifts from the JSON.
//
// Run: node scripts/sync-engine-tokens.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SECTIONS = ['canvas', 'keyframes', 'temperature', 'rareTraits'];

const tokens = JSON.parse(readFileSync(join(ROOT, 'docs/design-tokens.json'), 'utf8'));

const subset = { schemaVersion: tokens.schemaVersion, generatorVersion: tokens.generatorVersion };
for (const key of SECTIONS) {
  if (!(key in tokens)) throw new Error(`docs/design-tokens.json is missing "${key}"`);
  subset[key] = tokens[key];
}

const source = `// GENERATED FILE — do not edit by hand.
// Written by scripts/sync-engine-tokens.mjs from docs/design-tokens.json (sections:
// ${SECTIONS.join(', ')}). gen-v1.js consumes these numbers directly so that a later change to
// the live UI tokens cannot alter art that was already posted. \`npm run test:unit\` fails if
// this copy drifts from the JSON.

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

export const ENGINE_TOKENS = deepFreeze(${JSON.stringify(subset, null, 2)});
`;

writeFileSync(join(ROOT, 'src/engine/tokens-v1.js'), source);
console.log('wrote src/engine/tokens-v1.js', `(${source.length} bytes)`);
