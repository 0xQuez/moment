// Moment — abuse/privacy, message-filter, stamp, weather and image-validation unit tests.
//
// Run: npm run test:unit   (node --test tests/*.test.mjs)
//
// Exercises the exact modules the API routes run (Node 22 strips the TypeScript types):
//   src/lib/abuse.ts    hashIp, hashVisitorId, extractClientIp, cookies, validateAndFilterMessage,
//                       findSlurs, checkAndRecordRateLimit
//   src/lib/clock.ts    local clock formatting + the ownership stamp
//   src/lib/weather.ts  Open-Meteo parsing, city overrides, TTL cache / fallback paths
//   src/lib/images.ts   snapshot + thumbnail data-URL validation
//
// No network: Open-Meteo is stubbed through globalThis.fetch.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  assertHashSalt,
  buildVisitorCookie,
  checkAndRecordRateLimit,
  extractClientIp,
  findSlurs,
  hashIp,
  hashVisitorId,
  isValidUuid,
  MESSAGE_MAX_CHARS,
  newVisitorId,
  normalizeForSlurMatch,
  parseVisitorCookie,
  validateAndFilterMessage,
  VISITOR_COOKIE,
  VISITOR_COOKIE_MAX_AGE,
} from '../src/lib/abuse.ts';
import {
  formatClockHours,
  formatStamp,
  hoursFromLocalClock,
  isValidTimeZone,
  localClockParts,
  round4,
  wrapHours,
} from '../src/lib/clock.ts';
import {
  CITY_OVERRIDES,
  clearWeatherCache,
  FALLBACK_WEATHER,
  findCityOverride,
  getWeather,
  parseOpenMeteoWeather,
  weatherCacheKey,
} from '../src/lib/weather.ts';
import { IMAGE_MAX_BYTES, parseImageDataUrl } from '../src/lib/images.ts';
import slurList from '../src/lib/slur-list.json' with { type: 'json' };

const TEST_SALT = 'test-salt-not-a-real-secret';
const originalSalt = process.env.IP_HASH_SALT;

test.beforeEach(() => {
  process.env.IP_HASH_SALT = TEST_SALT;
});

test.after(() => {
  if (originalSalt === undefined) delete process.env.IP_HASH_SALT;
  else process.env.IP_HASH_SALT = originalSalt;
});

// ---------------------------------------------------------------------------
// 1. IP + visitor hashing
// ---------------------------------------------------------------------------

test('hashIp: sha256(ip + salt) is deterministic, salted, and never the raw IP', () => {
  const ip = '203.0.113.7';
  const hashed = hashIp(ip);

  assert.match(hashed, /^[0-9a-f]{64}$/, 'hashIp must return 64 lowercase hex chars');
  assert.notEqual(hashed, ip);
  assert.equal(hashed.includes(ip), false, 'hash must not contain the raw IP');
  assert.equal(hashIp(ip), hashed, 'same ip + same salt -> same hash');

  const expected = createHash('sha256').update(ip + TEST_SALT).digest('hex');
  assert.equal(hashed, expected, 'hashIp must be sha256(ip + IP_HASH_SALT)');

  // Different inputs never collide on the hash.
  assert.notEqual(hashIp('203.0.113.8'), hashed);

  // Without the salt the digest differs (and is not what production would store).
  delete process.env.IP_HASH_SALT;
  const unsalted = hashIp(ip);
  assert.notEqual(unsalted, hashed);
  assert.equal(unsalted, createHash('sha256').update(ip).digest('hex'));
  assert.equal(unsalted, hashIp(ip), 'unsalted hash is still deterministic');
  process.env.IP_HASH_SALT = TEST_SALT;
});

test('assertHashSalt: throws when IP_HASH_SALT is missing, silent when set', () => {
  assert.doesNotThrow(() => assertHashSalt());
  delete process.env.IP_HASH_SALT;
  assert.throws(() => assertHashSalt(), /IP_HASH_SALT/);
  process.env.IP_HASH_SALT = TEST_SALT;
});

test('hashVisitorId: same salt formula as hashIp, distinct inputs distinct hashes', () => {
  const vid = '3f1e9d0c-4b2a-4f6e-9a1d-0b2c3d4e5f60';
  assert.equal(hashVisitorId(vid), createHash('sha256').update(vid + TEST_SALT).digest('hex'));
  assert.notEqual(hashVisitorId(vid), hashVisitorId('11111111-2222-4333-8444-555555555555'));
  assert.notEqual(hashVisitorId(vid), vid);
});

test('extractClientIp: first x-forwarded-for entry, then x-real-ip, then loopback', () => {
  const req = (headers) => ({ headers: { get: (name) => headers[name] ?? null } });

  assert.equal(extractClientIp(req({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })), '203.0.113.7');
  assert.equal(extractClientIp(req({ 'x-forwarded-for': ' 198.51.100.4 ' })), '198.51.100.4');
  assert.equal(
    extractClientIp(req({ 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '198.51.100.9' })),
    '203.0.113.7',
  );
  assert.equal(extractClientIp(req({ 'x-real-ip': '198.51.100.9' })), '198.51.100.9');
  assert.equal(extractClientIp(req({})), '127.0.0.1');
  assert.equal(extractClientIp(req({ 'x-forwarded-for': ' , ' })), '127.0.0.1');
});

// ---------------------------------------------------------------------------
// 2. Anonymous visitor cookie
// ---------------------------------------------------------------------------

test('visitor cookie: HttpOnly/SameSite=Lax/Path=/ + 1 year, Secure only in production', () => {
  const vid = newVisitorId();
  assert.equal(isValidUuid(vid), true);

  const dev = buildVisitorCookie(vid, { secure: false });
  assert.ok(dev.startsWith(`${VISITOR_COOKIE}=${vid};`));
  assert.match(dev, /Path=\//);
  assert.match(dev, /HttpOnly/);
  assert.match(dev, /SameSite=Lax/);
  assert.match(dev, new RegExp(`Max-Age=${VISITOR_COOKIE_MAX_AGE}`));
  assert.equal(/Secure/.test(dev), false);

  const prod = buildVisitorCookie(vid, { secure: true });
  assert.match(prod, /; Secure$/);
  assert.equal(VISITOR_COOKIE, 'moment_vid');
  assert.equal(VISITOR_COOKIE_MAX_AGE, 31536000);
});

test('parseVisitorCookie: round-trips a UUID, ignores junk and non-UUID values', () => {
  const vid = newVisitorId();
  assert.equal(parseVisitorCookie(buildVisitorCookie(vid, { secure: false })), vid);
  assert.equal(parseVisitorCookie(`other=1; ${VISITOR_COOKIE}=${vid}; theme=dark`), vid);
  assert.equal(parseVisitorCookie('other=1'), null);
  assert.equal(parseVisitorCookie(`${VISITOR_COOKIE}=not-a-uuid`), null);
  assert.equal(parseVisitorCookie(`${VISITOR_COOKIE}=`), null);
  assert.equal(parseVisitorCookie(null), null);
  assert.equal(parseVisitorCookie(''), null);
  assert.equal(parseVisitorCookie('moment_vid=%E0%A4%A'), null);
});

// ---------------------------------------------------------------------------
// 3. Slur list + matcher
// ---------------------------------------------------------------------------

test('slur list: generated v1.0.0, 156 lowercase single-spaced sorted unique terms', () => {
  assert.equal(slurList.version, '1.0.0');
  assert.equal(slurList.terms.length, 156);
  assert.equal(slurList.terms.length, slurList.audit.count);
  assert.deepEqual([...slurList.terms].sort(), [...slurList.terms], 'terms must be sorted');
  assert.equal(new Set(slurList.terms).size, slurList.terms.length, 'terms must be unique');
  for (const term of slurList.terms) {
    assert.match(term, /^[a-z]+(?:[- ][a-z]+)*$/, `bad term: ${term}`);
    assert.equal(term, term.trim());
    // The matcher normalises both sides, so every term must still be a non-empty token run.
    assert.match(normalizeForSlurMatch(term), /^[a-z]+(?: [a-z]+)*$/, `term normalises badly: ${term}`);
  }
});

test('slur matcher: catches leet/accent/zero-width/full-width/repeat obfuscations', () => {
  const cases = [
    ['n1gg3r', 'nigger'],
    ['you are a faggot', 'faggot'],
    ['white power now', 'white power'],
    ['neo-nazi rally', 'neo nazi'],
    ['SHIIIIIT', 'shit'],
    ['fuuuuck this', 'fuck'],
    ['NÏGGER', 'nigger'],
    ['n\u200bigger', 'nigger'],
    ['ＦＡＧＧＯＴ', 'faggot'],
    ['you f4gg0t', 'faggot'],
    ['saaand nigger', 'sand nigger'],
    ['sand_nigger', 'sand nigger'],
    ['sand.nigger', 'sand nigger'],
  ];
  for (const [text, expected] of cases) {
    assert.ok(findSlurs(text).includes(expected), `expected "${expected}" from "${text}"`);
  }
  // Documented limitations / negatives: no substring matching.
  assert.deepEqual(findSlurs('sandnigger'), []);
  assert.deepEqual(findSlurs('f*ck you'), []);
  assert.deepEqual(findSlurs('s h i t'), []);
});

test('slur matcher: zero false positives on benign sentences', () => {
  const benign = [
    'hello',
    'pass the class',
    'night ocean breeze',
    'sunset over Dania Beach',
    'a quiet cathedral moment',
    'the vinyl record spins',
    'thunderstorm rolling in',
    'Scunthorpe United',
    'my therapist appointment',
    'cocktail hour at the peninsula',
    'grass and bass guitars',
    'classic assess pass',
    'assassin on the hill',
    'shiitake mushrooms',
    'Cumberland and Sussex',
    'Middlesex',
    'Dickens wrote novels',
    'a chink of light through the blind',
    'crackers and cheese',
    'guinea pig',
    'the pool spade',
    'nip in the air',
    'a spooky story',
    'hoe the garden',
    'pansy flowers',
    'twinkling stars',
    'homo sapiens',
    'swastika history lecture',
    'grasshopper',
    'the rapeseed field',
    'Essex county',
    'shuttlecock',
    'brass instruments',
    'classical vinyl',
  ];
  for (const text of benign) {
    assert.deepEqual(findSlurs(text), [], `false positive on "${text}"`);
  }
});

test('normalizeForSlurMatch: NFKD, leet, separators, repeat collapse', () => {
  assert.equal(normalizeForSlurMatch('SHIIIIIT'), 'shit');
  assert.equal(normalizeForSlurMatch('NÏGGER'), 'nigger');
  assert.equal(normalizeForSlurMatch('neo-nazi'), 'neo nazi');
  assert.equal(normalizeForSlurMatch('a1b3c!'), 'aibeci');
});

// ---------------------------------------------------------------------------
// 4. validateAndFilterMessage
// ---------------------------------------------------------------------------

test('validateAndFilterMessage: empty, whitespace-only and non-string are EMPTY', () => {
  for (const value of ['', '   ', '\n\t  \n', null, undefined, 42, {}, []]) {
    const result = validateAndFilterMessage(value);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'EMPTY');
    assert.equal(typeof result.error, 'string');
  }
});

test('validateAndFilterMessage: length is 1..140 unicode code points', () => {
  const tooLong = 'a'.repeat(MESSAGE_MAX_CHARS + 1);
  assert.equal(validateAndFilterMessage(tooLong).code, 'TOO_LONG');

  const exact = 'a'.repeat(MESSAGE_MAX_CHARS);
  const ok = validateAndFilterMessage(exact);
  assert.equal(ok.ok, true);
  assert.equal(ok.message, exact);

  // 140 multi-byte code points fit; 141 do not (UTF-8 bytes are irrelevant to the limit).
  const emoji = '🌧'.repeat(MESSAGE_MAX_CHARS);
  assert.equal([...emoji].length, 140);
  const emojiOk = validateAndFilterMessage(emoji);
  assert.equal(emojiOk.ok, true);
  assert.equal(emojiOk.message, emoji);
  // An emoji outside the BMP is 1 code point, so 141 of them is over the limit.
  assert.equal(validateAndFilterMessage('🌧'.repeat(MESSAGE_MAX_CHARS + 1)).code, 'TOO_LONG');

  // Whitespace is trimmed before the length check.
  assert.equal(validateAndFilterMessage(`   ${exact}   `).ok, true);
  // CRLF normalises to LF, control chars are dropped.
  const mixed = validateAndFilterMessage('  line one\r\nline two\u0007  ');
  assert.equal(mixed.ok, true);
  assert.equal(mixed.message, 'line one\nline two');
});

test('validateAndFilterMessage: links, domains, shorteners and bare IPs are LINK_BLOCKED', () => {
  const blocked = [
    'check https://evil.com',
    'http://example.org/path',
    'go to www.example.com',
    'visit foo.com',
    'foo.com',
    'bit.ly/x',
    't.me/somechannel',
    'evil.com/path?q=1',
    'my site is example.io',
    'sub.domain.co.uk',
    'ftp://files.example.net',
    'connect to 203.0.113.7',
    'café.com',
    'HTTPS://EVIL.COM',
  ];
  for (const text of blocked) {
    const result = validateAndFilterMessage(text);
    assert.equal(result.ok, false, `should block: ${text}`);
    assert.equal(result.code, 'LINK_BLOCKED', `wrong code for: ${text}`);
  }

  const allowed = [
    'hello world',
    'we met at 2.5 degrees',
    'Mr. Smith said hi',
    'version 1.0.0',
    'e.g. this is fine',
    'node.js is fun',
    'I live in Dania Beach',
    'U.S.A. forever',
    'a quiet cathedral moment',
    '3.14159',
    'Reykjavik at dawn',
  ];
  for (const text of allowed) {
    const result = validateAndFilterMessage(text);
    assert.equal(result.ok, true, `should allow: ${text} (got ${result.code ?? 'ok'})`);
  }
});

test('validateAndFilterMessage: slurs are SLUR_BLOCKED and never echoed back', () => {
  const result = validateAndFilterMessage('you are a n1gg3r');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'SLUR_BLOCKED');
  assert.equal(/n1gg3r|nigger/i.test(result.error), false, 'error must not echo the matched term');

  assert.equal(validateAndFilterMessage('white power rally').code, 'SLUR_BLOCKED');
  assert.equal(validateAndFilterMessage('quiet ocean breeze tonight').ok, true);
});

// ---------------------------------------------------------------------------
// 5. Rate limits (fake Supabase client with a rate_events-only chain)
// ---------------------------------------------------------------------------

function makeFakeSupabase(initialRows = []) {
  const rows = initialRows.map((row) => ({ ...row }));
  const from = (table) => {
    if (table !== 'rate_events') throw new Error(`unexpected table: ${table}`);
    const state = { filters: [], ascending: true, limit: null };
    let pendingInsert = null;

    const execute = () => {
      if (pendingInsert) {
        rows.push(pendingInsert);
        return { data: null, error: null };
      }
      let result = rows.filter((row) => state.filters.every((fn) => fn(row)));
      result = result.sort((a, b) =>
        state.ascending ? Date.parse(a.created_at) - Date.parse(b.created_at) : Date.parse(b.created_at) - Date.parse(a.created_at),
      );
      if (state.limit !== null) result = result.slice(0, state.limit);
      return { data: result.map((row) => ({ created_at: row.created_at })), error: null };
    };

    const query = {
      select: () => query,
      eq: (col, val) => {
        state.filters.push((row) => row[col] === val);
        return query;
      },
      gte: (col, val) => {
        state.filters.push((row) => (col === 'created_at' ? Date.parse(row[col]) >= Date.parse(val) : row[col] >= val));
        return query;
      },
      order: (_col, options) => {
        state.ascending = options?.ascending !== false;
        return query;
      },
      limit: (n) => {
        state.limit = n;
        return query;
      },
      insert: (row) => {
        pendingInsert = { ...row, created_at: new Date().toISOString() };
        return query;
      },
      then: (resolve, reject) => Promise.resolve().then(execute).then(resolve, reject),
    };
    return query;
  };
  return { client: { from }, rows };
}

const isoAgo = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();

test('rate limit: post allows 5 per rolling hour, then refuses with Retry-After', async () => {
  const ipHash = 'f'.repeat(64);
  const fake = makeFakeSupabase(
    [1, 2, 3, 4].map((n) => ({ ip_hash: ipHash, action: 'post', created_at: isoAgo(n * 60) })),
  );

  const fifth = await checkAndRecordRateLimit(fake.client, ipHash, 'post');
  assert.equal(fifth.allowed, true);
  assert.equal(fifth.remaining, 0);
  assert.equal(fake.rows.length, 5);

  const sixth = await checkAndRecordRateLimit(fake.client, ipHash, 'post');
  assert.equal(sixth.allowed, false);
  assert.equal(sixth.limit, 5);
  assert.equal(sixth.windowSeconds, 3600);
  assert.ok(sixth.retryAfterSeconds >= 1 && sixth.retryAfterSeconds <= 3600, 'retry-after inside the window');
  assert.equal(fake.rows.length, 5, 'a refused request must not be recorded');
});

test('rate limit: events older than the window do not count; other actions/ips are separate', async () => {
  const ipHash = 'a'.repeat(64);
  const fake = makeFakeSupabase([
    ...[1, 2, 3, 4, 5].map((n) => ({ ip_hash: ipHash, action: 'post', created_at: isoAgo(3700 + n) })),
    ...[1, 2, 3, 4, 5].map((n) => ({ ip_hash: 'b'.repeat(64), action: 'post', created_at: isoAgo(n) })),
    ...[1, 2, 3, 4, 5].map((n) => ({ ip_hash: ipHash, action: 'load', created_at: isoAgo(n) })),
  ]);
  const result = await checkAndRecordRateLimit(fake.client, ipHash, 'post');
  assert.equal(result.allowed, true);
});

test('rate limit: load allows 60 per rolling minute, report 20 per rolling hour', async () => {
  const ipHash = 'c'.repeat(64);
  const loads = makeFakeSupabase(
    Array.from({ length: 59 }, (_, i) => ({ ip_hash: ipHash, action: 'load', created_at: isoAgo(i) })),
  );
  assert.equal((await checkAndRecordRateLimit(loads.client, ipHash, 'load')).allowed, true);
  const blockedLoad = await checkAndRecordRateLimit(loads.client, ipHash, 'load');
  assert.equal(blockedLoad.allowed, false);
  assert.equal(blockedLoad.limit, 60);
  assert.equal(blockedLoad.windowSeconds, 60);
  assert.ok(blockedLoad.retryAfterSeconds >= 1 && blockedLoad.retryAfterSeconds <= 60);

  const reports = makeFakeSupabase(
    Array.from({ length: 20 }, (_, i) => ({ ip_hash: ipHash, action: 'report', created_at: isoAgo(i * 30) })),
  );
  const blockedReport = await checkAndRecordRateLimit(reports.client, ipHash, 'report');
  assert.equal(blockedReport.allowed, false);
  assert.equal(blockedReport.limit, 20);
  assert.equal(blockedReport.windowSeconds, 3600);
});

test('rate limit: a database error fails open (page must still load)', async () => {
  const failing = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({ gte: () => ({ order: () => ({ limit: async () => ({ data: null, error: { message: 'boom' } }) }) }) }),
        }),
      }),
    }),
  };
  const result = await checkAndRecordRateLimit(failing, 'd'.repeat(64), 'load');
  assert.equal(result.allowed, true);
  assert.equal(result.degraded, true);
});

// ---------------------------------------------------------------------------
// 6. Local clock formatting + ownership stamp
// ---------------------------------------------------------------------------

test('formatClockHours: 12-hour label from a 0..24 float', () => {
  assert.equal(formatClockHours(2.6), '2:36 AM');
  assert.equal(formatClockHours(0), '12:00 AM');
  assert.equal(formatClockHours(0.004), '12:00 AM');
  assert.equal(formatClockHours(0.5), '12:30 AM');
  assert.equal(formatClockHours(11.9999), '12:00 PM');
  assert.equal(formatClockHours(12), '12:00 PM');
  assert.equal(formatClockHours(13.5), '1:30 PM');
  assert.equal(formatClockHours(23.99), '11:59 PM');
  assert.equal(formatClockHours(24), '12:00 AM');
  assert.equal(formatClockHours(Number.NaN), '12:00 AM');
});

test('formatStamp: "Moment #1,284, Dania Beach, 2:36 AM"', () => {
  assert.equal(formatStamp(1284, 'Dania Beach', '2:36 AM'), 'Moment #1,284, Dania Beach, 2:36 AM');
  assert.equal(formatStamp(1, 'Tokyo', '5:05 PM'), 'Moment #1, Tokyo, 5:05 PM');
  assert.equal(formatStamp(1234567, 'Reykjavik', '12:00 AM'), 'Moment #1,234,567, Reykjavik, 12:00 AM');
  assert.equal(formatStamp(0, '', ''), 'Moment #0, Unknown city, 12:00 AM');
});

test('localClockParts / hoursFromLocalClock: timezone-correct wall clock', () => {
  const winter = new Date('2026-12-28T07:36:00Z');
  const ny = localClockParts(winter, 'America/New_York');
  assert.deepEqual(ny, { year: 2026, month: 12, day: 28, hour: 2, minute: 36, second: 0 });
  assert.equal(formatClockHours(round4(hoursFromLocalClock(ny))), '2:36 AM');

  const tokyo = localClockParts(winter, 'Asia/Tokyo');
  assert.equal(tokyo.hour, 16);
  assert.equal(tokyo.minute, 36);

  // Day rollover in the visitor's zone, not in UTC.
  const newYearsEve = new Date('2026-12-31T20:00:00Z');
  const tokyoNewYear = localClockParts(newYearsEve, 'Asia/Tokyo');
  assert.deepEqual(
    { year: tokyoNewYear.year, month: tokyoNewYear.month, day: tokyoNewYear.day, hour: tokyoNewYear.hour },
    { year: 2027, month: 1, day: 1, hour: 5 },
  );

  // Unknown zones fall back to UTC instead of throwing.
  assert.equal(localClockParts(winter, 'Not/AZone').hour, 7);
  assert.equal(isValidTimeZone('America/New_York'), true);
  assert.equal(isValidTimeZone('America/New_York; drop table'), false);
  assert.equal(isValidTimeZone(''), false);
  assert.equal(wrapHours(24), 0);
  assert.equal(wrapHours(-1), 23);
  assert.equal(wrapHours(25.5), 1.5);
});

// ---------------------------------------------------------------------------
// 7. Weather: city overrides, parsing, cache, fallback
// ---------------------------------------------------------------------------

const REQUIRED_CITIES = [
  'Dania Beach',
  'Tokyo',
  'Reykjavik',
  'London',
  'New York',
  'San Francisco',
  'Sydney',
  'Buenos Aires',
  'Cairo',
  'Seattle',
];

test('city overrides: required cities exist with valid timezones and coordinates', () => {
  for (const city of REQUIRED_CITIES) {
    const entry = CITY_OVERRIDES.find((c) => c.city === city);
    assert.ok(entry, `missing city override: ${city}`);
    assert.equal(isValidTimeZone(entry.tz), true, `${city} tz invalid`);
    assert.ok(entry.lat >= -90 && entry.lat <= 90, `${city} lat out of range`);
    assert.ok(entry.lon >= -180 && entry.lon <= 180, `${city} lon out of range`);
    assert.match(entry.country, /^[A-Z]{2}$/);
  }
});

test('findCityOverride: case/space/country tolerant, unknown names return null', () => {
  const tokyo = findCityOverride('Tokyo');
  assert.equal(tokyo.city, 'Tokyo');
  assert.equal(tokyo.country, 'JP');
  assert.equal(tokyo.tz, 'Asia/Tokyo');
  assert.equal(findCityOverride('  tokyo  ').city, 'Tokyo');
  assert.equal(findCityOverride('Tokyo, JP').city, 'Tokyo');
  assert.equal(findCityOverride('new   york').city, 'New York');
  assert.equal(findCityOverride('Dania Beach').tz, 'America/New_York');
  assert.equal(findCityOverride('Reykjavik').lat, 64.1466);

  assert.equal(findCityOverride('Atlantis'), null);
  assert.equal(findCityOverride('Tokyo, US'), null);
  assert.equal(findCityOverride(''), null);
  assert.equal(findCityOverride(null), null);
  assert.equal(findCityOverride(undefined), null);
  assert.equal(findCityOverride('x'.repeat(200)), null);
});

test('parseOpenMeteoWeather: maps the research-doc sample, rejects garbage', () => {
  const sample = {
    latitude: 26.0578,
    longitude: -80.137955,
    current_units: { temperature_2m: '°C', cloud_cover: '%', rain: 'mm', wind_speed_10m: 'km/h' },
    current: {
      time: '2026-12-28T12:15',
      interval: 900,
      temperature_2m: 18.6,
      cloud_cover: 6,
      rain: 0,
      wind_speed_10m: 9.5,
      wind_direction_10m: 334,
      weather_code: 0,
    },
  };
  assert.deepEqual(parseOpenMeteoWeather(sample), {
    temperature_c: 18.6,
    cloud_cover_pct: 6,
    rain_mm: 0,
    wind_kph: 9.5,
    wind_dir_deg: 334,
    weather_code: 0,
  });

  // Out-of-range values are clamped, direction wraps.
  const wild = parseOpenMeteoWeather({
    current: { temperature_2m: 500, cloud_cover: 180, rain: -2, wind_speed_10m: -1, wind_direction_10m: 725, weather_code: 96 },
  });
  assert.equal(wild.temperature_c, 60);
  assert.equal(wild.cloud_cover_pct, 100);
  assert.equal(wild.rain_mm, 0);
  assert.equal(wild.wind_kph, 0);
  assert.equal(wild.wind_dir_deg, 5);
  assert.equal(wild.weather_code, 96);

  assert.equal(parseOpenMeteoWeather(null), null);
  assert.equal(parseOpenMeteoWeather({}), null);
  assert.equal(parseOpenMeteoWeather({ current: {} }), null);
  assert.equal(parseOpenMeteoWeather({ current: { temperature_2m: 'NaN' } }), null);
});

test('weather cache: live -> cache, concurrent callers share one fetch, failure falls back', async () => {
  const realFetch = globalThis.fetch;
  const payload = {
    current: {
      temperature_2m: 18.6,
      cloud_cover: 6,
      rain: 0,
      wind_speed_10m: 9.5,
      wind_direction_10m: 334,
      weather_code: 0,
    },
  };
  const okResponse = () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });

  try {
    // -- fallback when the upstream throws
    clearWeatherCache();
    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    const fallback = await getWeather(10.1, 20.2);
    assert.equal(fallback.source, 'fallback');
    assert.equal(fallback.temperature_c, FALLBACK_WEATHER.temperature_c);
    assert.equal(fallback.weather_code, 0);

    // The failure is remembered briefly: a second visitor does not pay the timeout again.
    let callsAfterFailure = 0;
    globalThis.fetch = async () => {
      callsAfterFailure++;
      return okResponse();
    };
    const second = await getWeather(10.1, 20.2);
    assert.equal(callsAfterFailure, 0, 'recent failure must be cached');
    assert.equal(second.source, 'fallback');

    // -- live fetch, then cache hit without a second request
    clearWeatherCache();
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return okResponse();
    };
    const live = await getWeather(11.3, 21.4);
    assert.equal(live.source, 'live');
    assert.equal(live.temperature_c, 18.6);
    assert.equal(live.cloud_cover_pct, 6);
    assert.equal(live.wind_kph, 9.5);
    assert.equal(live.wind_dir_deg, 334);
    assert.equal(live.weather_code, 0);
    assert.equal(urls.length, 1);
    assert.match(urls[0], /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
    assert.match(urls[0], /latitude=11\.3000&longitude=21\.4000/);
    assert.match(urls[0], /current=temperature_2m,cloud_cover,rain,wind_speed_10m,wind_direction_10m,weather_code/);
    assert.match(urls[0], /timezone=auto/);
    assert.equal(weatherCacheKey(11.3, 21.4), '11.3,21.4');

    const cached = await getWeather(11.3, 21.4);
    assert.equal(cached.source, 'cache');
    assert.equal(cached.temperature_c, 18.6);
    assert.equal(urls.length, 1, 'cache hit must not call Open-Meteo again');

    // Nearby coordinates in the same ~11 km cell share the entry.
    const nearby = await getWeather(11.32, 21.44);
    assert.equal(nearby.source, 'cache');
    assert.equal(urls.length, 1);

    // -- concurrent callers share one in-flight request
    clearWeatherCache();
    let concurrentFetches = 0;
    globalThis.fetch = async () => {
      concurrentFetches++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return okResponse();
    };
    const [a, b, c] = await Promise.all([getWeather(12.1, 22.2), getWeather(12.1, 22.2), getWeather(12.1, 22.2)]);
    assert.equal(concurrentFetches, 1, 'three concurrent visitors in one city = one Open-Meteo call');
    assert.equal(a.source, 'live');
    assert.equal(b.source, 'cache');
    assert.equal(c.source, 'cache');
    assert.equal(b.temperature_c, 18.6);

    // -- after the TTL expires, a failing upstream serves the last good reading as stale
    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => fakeNow;
    try {
      fakeNow += 11 * 60 * 1000;
      globalThis.fetch = async () => {
        throw new Error('upstream wedged');
      };
      const stale = await getWeather(12.1, 22.2);
      assert.equal(stale.source, 'stale');
      assert.equal(stale.temperature_c, 18.6);
      assert.equal(stale.cloud_cover_pct, 6);
    } finally {
      Date.now = realNow;
    }
  } finally {
    globalThis.fetch = realFetch;
    clearWeatherCache();
  }
});

// ---------------------------------------------------------------------------
// 8. Snapshot / thumbnail data-URL validation
// ---------------------------------------------------------------------------

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
]);

const dataUrl = (mime, bytes) => `data:${mime};base64,${bytes.toString('base64')}`;

test('parseImageDataUrl: accepts PNG and WebP data URLs within the caps', () => {
  const png = parseImageDataUrl(dataUrl('image/png', PNG_BYTES), 'snapshot');
  assert.equal(png.ok, true);
  assert.equal(png.ext, 'png');
  assert.equal(png.contentType, 'image/png');
  assert.deepEqual(png.buffer, PNG_BYTES);

  const webp = parseImageDataUrl(dataUrl('image/webp', WEBP_BYTES), 'thumbnail');
  assert.equal(webp.ok, true);
  assert.equal(webp.ext, 'webp');
  assert.equal(webp.contentType, 'image/webp');
});

test('parseImageDataUrl: rejects missing, wrong type, riffs without magic, oversize', () => {
  assert.equal(parseImageDataUrl(undefined, 'snapshot').code, 'IMAGE_MISSING');
  assert.equal(parseImageDataUrl('', 'thumbnail').code, 'IMAGE_MISSING');
  assert.equal(parseImageDataUrl(null, 'snapshot').code, 'IMAGE_MISSING');

  // Wrong declared mime, no data URL, JPEG, raw base64.
  assert.equal(parseImageDataUrl(dataUrl('image/jpeg', PNG_BYTES), 'snapshot').code, 'IMAGE_INVALID');
  assert.equal(parseImageDataUrl('not-a-data-url', 'snapshot').code, 'IMAGE_INVALID');
  assert.equal(parseImageDataUrl(PNG_BYTES.toString('base64'), 'snapshot').code, 'IMAGE_INVALID');
  assert.equal(parseImageDataUrl('data:image/png;base64,***', 'snapshot').code, 'IMAGE_INVALID');

  // Claims PNG, carries WebP bytes (and vice versa) -> magic check rejects.
  assert.equal(parseImageDataUrl(dataUrl('image/png', WEBP_BYTES), 'snapshot').code, 'IMAGE_INVALID');
  assert.equal(parseImageDataUrl(dataUrl('image/webp', PNG_BYTES), 'snapshot').code, 'IMAGE_INVALID');
  // Claims PNG, carries plain text bytes.
  assert.equal(parseImageDataUrl(dataUrl('image/png', Buffer.from('hello world, not a png')), 'snapshot').code, 'IMAGE_INVALID');

  // Size caps: snapshot 4 MB, thumbnail 512 KB.
  assert.equal(IMAGE_MAX_BYTES.snapshot, 4 * 1024 * 1024);
  assert.equal(IMAGE_MAX_BYTES.thumbnail, 512 * 1024);

  const bigThumb = Buffer.concat([PNG_BYTES, Buffer.alloc(IMAGE_MAX_BYTES.thumbnail + 1 - PNG_BYTES.length, 1)]);
  assert.equal(parseImageDataUrl(dataUrl('image/png', bigThumb), 'thumbnail').code, 'IMAGE_TOO_LARGE');

  const atLimitThumb = Buffer.concat([PNG_BYTES, Buffer.alloc(IMAGE_MAX_BYTES.thumbnail - PNG_BYTES.length, 1)]);
  assert.equal(parseImageDataUrl(dataUrl('image/png', atLimitThumb), 'thumbnail').ok, true);

  const bigSnapshot = Buffer.concat([PNG_BYTES, Buffer.alloc(IMAGE_MAX_BYTES.snapshot + 1 - PNG_BYTES.length, 1)]);
  assert.equal(parseImageDataUrl(dataUrl('image/png', bigSnapshot), 'snapshot').code, 'IMAGE_TOO_LARGE');

  // An oversized string is refused on length before any decoding happens.
  const absurd = `data:image/png;base64,${'A'.repeat(IMAGE_MAX_BYTES.snapshot * 2)}`;
  assert.equal(parseImageDataUrl(absurd, 'snapshot').code, 'IMAGE_TOO_LARGE');
});
