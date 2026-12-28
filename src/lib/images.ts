// Moment — server-side validation for the posted snapshot + thumbnail data URLs.
//
// The browser hands us `canvas.toDataURL()` output. We accept PNG or WebP only, check the declared
// size before decoding, check the bytes after decoding, and check the magic numbers so a data URL
// that claims to be an image but is not can never reach the public bucket.

export type ImageKind = 'snapshot' | 'thumbnail';
export type ImageExt = 'png' | 'webp';
export type ImageContentType = 'image/png' | 'image/webp';

export interface ParsedImage {
  ok: true;
  buffer: Buffer;
  ext: ImageExt;
  contentType: ImageContentType;
  bytes: number;
}

export interface ImageRejection {
  ok: false;
  code: 'IMAGE_MISSING' | 'IMAGE_INVALID' | 'IMAGE_TOO_LARGE';
  error: string;
}

export type ImageCheckResult = ParsedImage | ImageRejection;

/** Caps from PLAN Q7 / M4a card: full snapshot <= 4 MB, 480 px thumbnail <= 512 KB. */
export const IMAGE_MAX_BYTES: Record<ImageKind, number> = {
  snapshot: 4 * 1024 * 1024,
  thumbnail: 512 * 1024,
};

const DATA_URL_RE = /^data:(image\/(?:png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];

function hasPngSignature(buffer: Buffer): boolean {
  if (buffer.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (buffer[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function hasWebpSignature(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  for (let i = 0; i < RIFF_SIGNATURE.length; i++) {
    if (buffer[i] !== RIFF_SIGNATURE[i]) return false;
  }
  return (
    buffer[8] === 0x57 && // W
    buffer[9] === 0x45 && // E
    buffer[10] === 0x42 && // B
    buffer[11] === 0x50 // P
  );
}

/**
 * Validate a `data:image/(png|webp);base64,...` string for the given kind.
 * Size is checked on the base64 length first so an oversized body is never decoded.
 */
export function parseImageDataUrl(value: unknown, kind: ImageKind): ImageCheckResult {
  const label = kind === 'snapshot' ? 'Snapshot' : 'Thumbnail';
  const maxBytes = IMAGE_MAX_BYTES[kind];

  if (typeof value !== 'string' || value === '') {
    return { ok: false, code: 'IMAGE_MISSING', error: `${label} image is required.` };
  }
  if (value.length > Math.ceil((maxBytes * 4) / 3) + 128) {
    return { ok: false, code: 'IMAGE_TOO_LARGE', error: `${label} image is too large.` };
  }
  const match = DATA_URL_RE.exec(value);
  if (!match) {
    return { ok: false, code: 'IMAGE_INVALID', error: `${label} must be a PNG or WebP data URL.` };
  }

  const mime = match[1].toLowerCase();
  const base64 = match[2];
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const estimatedBytes = Math.floor((base64.length * 3) / 4) - padding;
  if (estimatedBytes > maxBytes) {
    return { ok: false, code: 'IMAGE_TOO_LARGE', error: `${label} image is too large (${maxBytes / 1024} KB max).` };
  }

  const padded = base64.length % 4 === 0 ? base64 : base64 + '='.repeat(4 - (base64.length % 4));
  const buffer = Buffer.from(padded, 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) {
    return { ok: false, code: 'IMAGE_INVALID', error: `${label} image could not be decoded.` };
  }

  const isPng = mime === 'image/png' && hasPngSignature(buffer);
  const isWebp = mime === 'image/webp' && hasWebpSignature(buffer);
  if (!isPng && !isWebp) {
    return { ok: false, code: 'IMAGE_INVALID', error: `${label} image content does not match its type.` };
  }

  return {
    ok: true,
    buffer,
    ext: isPng ? 'png' : 'webp',
    contentType: isPng ? 'image/png' : 'image/webp',
    bytes: buffer.length,
  };
}
