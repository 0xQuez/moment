// Moment — free-text fields written by moderation and telemetry routes.
//
// One pure module (no imports, no Next runtime) so `tests/abuse.test.mjs` exercises the exact
// sanitising the API routes run. "The raw IP is never stored" has to hold for text a client
// pastes into `error_text`, `browser` or a report `reason` too: redaction replaces only address
// literals with `[ip]`, so diagnostic codes, messages, timestamps and the rest of the reason
// survive intact.

export const REDACTED_IP = '[ip]';

export const REPORT_REASON_MAX_CHARS = 140;
export const REPORT_DEFAULT_REASON = 'inappropriate';

const IPV4_RE =
  /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w.])/g;
const IPV6_BRACKETED_RE = /\[[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?:%[A-Za-z0-9._-]+)?\]/g;
const IPV6_FULL_RE =
  /(?<![0-9A-Za-z:.])(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}(?:%[A-Za-z0-9._-]+)?(?![0-9A-Za-z:.])/g;
// Compressed forms: `2001:db8::1`, `fe80::1%en0`, `::1`, `::`, `::ffff:192.0.2.1`. Deliberately
// requires a `::` so a wall-clock time (`12:34:56`) or a MAC address is left alone.
const IPV6_COMPRESSED_RE =
  /(?<![0-9A-Za-z:.])(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?::(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?(?::?(?:\d{1,3}\.){3}\d{1,3})?(?:%[A-Za-z0-9._-]+)?(?![0-9A-Za-z:.])/g;

/** Replaces IPv4 and IPv6 literals with `[ip]`; every other character is preserved. */
export function redactIpAddresses(text: string): string {
  return text
    .replace(IPV6_BRACKETED_RE, REDACTED_IP)
    .replace(IPV6_COMPRESSED_RE, REDACTED_IP)
    .replace(IPV6_FULL_RE, REDACTED_IP)
    .replace(IPV4_RE, REDACTED_IP);
}

/**
 * Report reason: control chars to spaces, whitespace collapsed, IP literals redacted, then capped
 * to 140 code points. The reason text itself is preserved — only addresses become `[ip]`.
 */
export function sanitizeReportReason(value: unknown): string {
  if (typeof value !== 'string') return REPORT_DEFAULT_REASON;
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return REPORT_DEFAULT_REASON;
  const redacted = redactIpAddresses(cleaned);
  const capped = [...redacted].slice(0, REPORT_REASON_MAX_CHARS).join('');
  return capped || REPORT_DEFAULT_REASON;
}
