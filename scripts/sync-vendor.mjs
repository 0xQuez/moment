#!/usr/bin/env node
// Copies the pinned browser bundles out of node_modules into public/vendor, verifies each
// file's SHA-256 against the pin recorded here, and records the result in docs/vendor-pins.json.
//
// Run: npm run sync-vendor
// Fails (exit 1) on any missing file, version drift or checksum mismatch.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Exact pins. A version bump is a code change here plus a new checksum.
const PINS = [
  {
    key: 'p5',
    pkg: 'p5',
    version: '2.4.0',
    sha256: '52f7ebada940f4dfdaf5aef0026e42ed15681d5c41d4f2cb819ba38b119fd9f2',
    source: 'node_modules/p5/lib/p5.min.js',
    vendor: 'public/vendor/p5.min.js',
    license: { id: 'LGPL-2.1', source: 'node_modules/p5/license.txt', vendor: 'public/vendor/p5.LICENSE.txt' },
    browserGlobal: 'p5',
  },
  {
    key: 'tone',
    pkg: 'tone',
    version: '15.1.22',
    sha256: 'e290952fa43d9a7a780182a83c6fccf44d79cb7ae2cba102ef1f2b9d98124e22',
    source: 'node_modules/tone/build/Tone.js',
    vendor: 'public/vendor/Tone.js',
    license: { id: 'MIT', source: 'node_modules/tone/LICENSE.md', vendor: 'public/vendor/Tone.LICENSE.md' },
    browserGlobal: 'Tone',
  },
];

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

const out = {
  schemaVersion: 1,
  generatedBy: 'scripts/sync-vendor.mjs',
  note: 'Browser bundles are copied byte-for-byte from node_modules. Never hand-edit a vendor file and never load a library from a URL.',
  libraries: {},
};

let failed = false;

for (const pin of PINS) {
  const installed = JSON.parse(readFileSync(join(ROOT, `node_modules/${pin.pkg}/package.json`), 'utf8'));

  if (installed.version !== pin.version) {
    console.error(`FAIL ${pin.pkg}: installed ${installed.version}, pinned ${pin.version}`);
    failed = true;
    continue;
  }

  const sourceAbs = join(ROOT, pin.source);
  const vendorAbs = join(ROOT, pin.vendor);
  const sourceSha = sha256(sourceAbs);

  if (sourceSha !== pin.sha256) {
    console.error(`FAIL ${pin.pkg}: source sha256 ${sourceSha} != pinned ${pin.sha256}`);
    failed = true;
    continue;
  }

  mkdirSync(dirname(vendorAbs), { recursive: true });
  copyFileSync(sourceAbs, vendorAbs);

  const vendorSha = sha256(vendorAbs);
  if (vendorSha !== pin.sha256) {
    console.error(`FAIL ${pin.pkg}: vendor sha256 ${vendorSha} != pinned ${pin.sha256}`);
    failed = true;
    continue;
  }

  copyFileSync(join(ROOT, pin.license.source), join(ROOT, pin.license.vendor));

  out.libraries[pin.key] = {
    package: pin.pkg,
    version: pin.version,
    license: pin.license.id,
    licenseFile: pin.license.vendor,
    source: pin.source,
    vendor: pin.vendor,
    sha256: vendorSha,
    bytes: statSync(vendorAbs).size,
    browserGlobal: pin.browserGlobal,
    appScriptTag: `<script src="/${pin.vendor.replace(/^public\//, '')}">`,
  };

  console.log(`ok ${pin.vendor} ${pin.version} ${vendorSha} ${statSync(vendorAbs).size}B`);
}

if (failed) process.exit(1);

writeFileSync(join(ROOT, 'docs/vendor-pins.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log('wrote docs/vendor-pins.json');
