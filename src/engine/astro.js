// Moment — small astronomy/calendar helpers (v1). Pure math on explicit inputs.
//
// Nothing here reads the clock or the host timezone: every function takes the timestamp or the
// numbers it needs as arguments, so a stored record replays to the same answer forever.

/** Synodic month (new moon to new moon) in days. */
export const SYNODIC_MONTH_DAYS = 29.530588853;

/** Julian day of the reference new moon, 2000-01-06 18:14 UTC. */
export const REFERENCE_NEW_MOON_JD = 2451550.1;

/** A phase this close to 0.5 (full) counts as a full moon: |phase - 0.5| <= 0.035. */
export const FULL_MOON_TOLERANCE = 0.035;

const ISO_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?)?\s*(Z|z|[+-]\d{2}:?\d{2})?$/;

/**
 * Parse an ISO-8601 timestamp into a Julian day (UTC).
 * Accepts `2026-12-28`, `2026-12-28T12:15`, `2026-12-28T12:15:30.500Z` and explicit offsets.
 * A timestamp without a zone is read as UTC.
 */
export function utcIsoToJulianDay(utcIsoString) {
  const m = ISO_PATTERN.exec(String(utcIsoString).trim());
  if (!m) throw new Error(`utcIsoToJulianDay: not an ISO-8601 timestamp: ${String(utcIsoString)}`);

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = m[4] === undefined ? 0 : Number(m[4]);
  const minute = m[5] === undefined ? 0 : Number(m[5]);
  const second = m[6] === undefined ? 0 : Number(m[6]);
  const zone = m[7];

  let offsetHours = 0;
  if (zone && zone !== 'Z' && zone !== 'z') {
    const sign = zone[0] === '-' ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    offsetHours = sign * (Number(digits.slice(0, 2)) + Number(digits.slice(2, 4)) / 60);
  }

  let y = year;
  let mo = month;
  if (mo <= 2) {
    y -= 1;
    mo += 12;
  }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  const dayFraction = (hour + minute / 60 + second / 3600 - offsetHours) / 24;

  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (mo + 1)) + day + dayFraction + b - 1524.5;
}

/**
 * Moon phase for a UTC timestamp, 0..1: 0 and 1 are new moon, 0.5 is full moon.
 * `computeMoonPhase('2024-01-25T17:54:00Z')` sits on 0.5.
 */
export function computeMoonPhase(utcIsoString) {
  const jd = utcIsoToJulianDay(utcIsoString);
  const cycles = (jd - REFERENCE_NEW_MOON_JD) / SYNODIC_MONTH_DAYS;
  return ((cycles % 1) + 1) % 1;
}

/** Full-moon window used for the rare trait: |phase - 0.5| <= 0.035. */
export function isFullMoon(phase) {
  return Math.abs(phase - 0.5) <= FULL_MOON_TOLERANCE;
}

const NORTHERN_SEASON = {
  1: 'winter',
  2: 'winter',
  3: 'spring',
  4: 'spring',
  5: 'spring',
  6: 'summer',
  7: 'summer',
  8: 'summer',
  9: 'autumn',
  10: 'autumn',
  11: 'autumn',
  12: 'winter',
};

const OPPOSITE_SEASON = { spring: 'autumn', autumn: 'spring', summer: 'winter', winter: 'summer' };

/**
 * Season for a calendar month (1..12) and latitude. `lat < 0` flips the hemispheres.
 */
export function computeSeason(monthIndex1To12, lat) {
  const month = (((Math.floor(Number(monthIndex1To12)) - 1) % 12) + 12) % 12 + 1;
  const northern = NORTHERN_SEASON[month];
  return Number(lat) < 0 ? OPPOSITE_SEASON[northern] : northern;
}

/** True inside the local 00:00 minute (hour in [0, 1/60)), which is the `local_midnight` trait. */
export function isLocalMidnight(timeOfDayHours) {
  const h = Number(timeOfDayHours);
  return Number.isFinite(h) && h >= 0 && h < 1 / 60;
}
