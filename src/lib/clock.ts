// Moment — local-clock formatting and the ownership stamp. Pure, no I/O, shared by the API routes
// and the unit tests.

/** Local time-of-day label, e.g. 2.6 -> "2:36 AM". Rounds to the nearest minute. */
export function formatClockHours(hours: number): string {
  const safe = Number.isFinite(hours) ? hours : 0;
  const totalMinutes = ((Math.round(safe * 60) % 1440) + 1440) % 1440;
  const hour24 = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  const meridiem = hour24 < 12 ? 'AM' : 'PM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(minute).padStart(2, '0')} ${meridiem}`;
}

/** "Moment #1,284, Dania Beach, 2:36 AM" — the ownership stamp on every posted moment. */
export function formatStamp(seq: number, city: string, localTime: string): string {
  const n = Number.isFinite(seq) ? Math.trunc(seq) : 0;
  const place = String(city ?? '').trim() || 'Unknown city';
  const time = String(localTime ?? '').trim() || formatClockHours(0);
  return `Moment #${n.toLocaleString('en-US')}, ${place}, ${time}`;
}

export interface LocalClockParts {
  year: number;
  /** 1..12 */
  month: number;
  /** 1..31 */
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** True for a timezone name `Intl` accepts (e.g. "America/New_York", "UTC"). */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.trim() === '' || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Wall-clock parts of `instant` in `timeZone`. Falls back to UTC if the zone is unknown, so a
 * bad header or a client-supplied string can never throw during a page load.
 */
export function localClockParts(instant: Date, timeZone: string): LocalClockParts {
  const zone = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour === 24 ? 0 : parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** Hours 0..24 from wall-clock parts, seconds included so the seed moves minute to minute. */
export function hoursFromLocalClock(parts: LocalClockParts): number {
  return parts.hour + parts.minute / 60 + parts.second / 3600;
}

/** Wrap any number into [0, 24). */
export function wrapHours(hours: number): number {
  const wrapped = ((hours % 24) + 24) % 24;
  return wrapped === 0 ? 0 : wrapped;
}

/** Round to 4 decimals (the engine's canonical rounding), mapping -0 to 0. */
export function round4(value: number): number {
  const rounded = Math.round(value * 1e4) / 1e4;
  return Object.is(rounded, -0) ? 0 : rounded;
}
