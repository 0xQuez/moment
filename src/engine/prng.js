// Moment — deterministic randomness (v1).
//
// Everything in this file is pure: same input string, same output, on every machine and every
// run. It never reads the clock, never reads the host, never talks to the network, and it does
// not use the platform RNG. The engine's art must be reproducible from the stored record alone.
//
// Two pieces:
//   hashString(str)  -> 64 lowercase hex chars (SHA-256 of the UTF-8 bytes), used for seed
//                       identity and for every named sub-stream key.
//   createPrng(seed) -> sfc32 stream seeded from SHA-256(seed): next(), range(), int(), pick().
//
// `makeNoise2D(seed)` provides smooth value noise for callers that want organic motion; it is
// seeded from the same hash so it is equally reproducible. p5's own noise/RNG is never used.

// ---------- SHA-256 (FIPS 180-4), pure JavaScript ----------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

// UTF-8 encoding written out by hand so the hash is identical in Node and in every browser
// (lone surrogates collapse to U+FFFD, matching the WHATWG encoder).
function utf8Bytes(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.codePointAt(i);
    if (cp > 0xffff) i++;
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    } else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
  }
  return out;
}

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function sha256Bytes(bytes) {
  const len = bytes.length;
  const total = ((len + 9 + 63) >> 6) << 6;
  const msg = new Uint8Array(total);
  for (let i = 0; i < len; i++) msg[i] = bytes[i];
  msg[len] = 0x80;

  const bitLen = len * 8;
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  msg[total - 8] = (hi >>> 24) & 0xff;
  msg[total - 7] = (hi >>> 16) & 0xff;
  msg[total - 6] = (hi >>> 8) & 0xff;
  msg[total - 5] = hi & 0xff;
  msg[total - 4] = (lo >>> 24) & 0xff;
  msg[total - 3] = (lo >>> 16) & 0xff;
  msg[total - 2] = (lo >>> 8) & 0xff;
  msg[total - 1] = lo & 0xff;

  let a = 0x6a09e667;
  let b = 0xbb67ae85;
  let c = 0x3c6ef372;
  let d = 0xa54ff53a;
  let e = 0x510e527f;
  let f = 0x9b05688c;
  let g = 0x1f83d9ab;
  let h = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = (msg[j] << 24) | (msg[j + 1] << 16) | (msg[j + 2] << 8) | msg[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let A = a;
    let B = b;
    let C = c;
    let D = d;
    let E = e;
    let F = f;
    let G = g;
    let H = h;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
      const ch = (E & F) ^ (~E & G);
      const t1 = (H + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
      const maj = (A & B) ^ (A & C) ^ (B & C);
      const t2 = (S0 + maj) >>> 0;

      H = G;
      G = F;
      F = E;
      E = (D + t1) >>> 0;
      D = C;
      C = B;
      B = A;
      A = (t1 + t2) >>> 0;
    }

    a = (a + A) >>> 0;
    b = (b + B) >>> 0;
    c = (c + C) >>> 0;
    d = (d + D) >>> 0;
    e = (e + E) >>> 0;
    f = (f + F) >>> 0;
    g = (g + G) >>> 0;
    h = (h + H) >>> 0;
  }

  const out = new Uint8Array(32);
  const parts = [a, b, c, d, e, f, g, h];
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (parts[i] >>> 24) & 0xff;
    out[i * 4 + 1] = (parts[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (parts[i] >>> 8) & 0xff;
    out[i * 4 + 3] = parts[i] & 0xff;
  }
  return out;
}

/** SHA-256 of the UTF-8 bytes of `str`, as 64 lowercase hex characters. */
export function hashString(str) {
  const bytes = sha256Bytes(utf8Bytes(String(str)));
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

function readU32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

/**
 * Deterministic PRNG stream (sfc32) seeded from SHA-256(seed).
 *
 * @param {string} seed  any string; the same seed always yields the same sequence
 * @returns {{next: () => number, range: (min: number, max: number) => number,
 *            int: (min: number, max: number) => number, pick: <T>(arr: T[]) => T}}
 *          `next()` is in [0, 1); `range` is [min, max); `int` is inclusive on both ends.
 */
export function createPrng(seed) {
  const bytes = sha256Bytes(utf8Bytes(String(seed)));
  let a = readU32(bytes, 0) | 0;
  let b = readU32(bytes, 4) | 0;
  let c = readU32(bytes, 8) | 0;
  let d = readU32(bytes, 12) | 0;

  function nextUint32() {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  }

  // Discard the first 12 outputs so that similar seeds diverge immediately.
  for (let i = 0; i < 12; i++) nextUint32();

  function next() {
    return nextUint32() / 4294967296;
  }

  function range(min, max) {
    return min + (max - min) * next();
  }

  function int(min, max) {
    return min + Math.floor(next() * (max - min + 1));
  }

  function pick(arr) {
    if (!arr || arr.length === 0) throw new Error('pick() needs a non-empty array');
    return arr[int(0, arr.length - 1)];
  }

  return { next, range, int, pick };
}

/**
 * Smooth 2D value noise in [-1, 1], seeded from a string. Same seed + same coordinates always
 * give the same value. Continuous, with a quintic fade, for slow organic drift.
 */
export function makeNoise2D(seed) {
  const bytes = sha256Bytes(utf8Bytes(String(seed)));
  const base = (readU32(bytes, 0) ^ readU32(bytes, 4)) | 0;

  function latticeValue(ix, iy) {
    let h = (Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ base) | 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }

  return function noise2D(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const v00 = latticeValue(ix, iy);
    const v10 = latticeValue(ix + 1, iy);
    const v01 = latticeValue(ix, iy + 1);
    const v11 = latticeValue(ix + 1, iy + 1);
    const top = v00 + (v10 - v00) * ux;
    const bottom = v01 + (v11 - v01) * ux;
    return (top + (bottom - top) * uy) * 2 - 1;
  };
}
