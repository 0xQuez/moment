// Moment — 4:5 snapshot + thumbnail capture (design-spec §5, PLAN Q7).
//
// The frame on screen, the stored snapshot and the replay comparison all come from the same pure
// renderer call at the same time: `renderFrame(p, recipe, t, { 800, 1000 })`. A snapshot is
// therefore re-rendered offscreen from the recipe at the captured `snapshot_t` instead of being
// read back out of the live canvas, so the device pixel ratio, the reveal CSS and the page
// around the canvas can never leak into the image. Every moment is captured at the logical
// 800x1000 size: 4:5, 1000 px tall (well under the 1600 px cap) and pixel-identical to a
// deterministic replay at the same `snapshot_t`.

export const SNAPSHOT_WIDTH = 800;
export const SNAPSHOT_HEIGHT = 1000;
export const THUMBNAIL_WIDTH = 384;
export const THUMBNAIL_HEIGHT = 480;
export const SNAPSHOT_MAX_HEIGHT = 1600;
export const SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;
export const THUMBNAIL_MAX_BYTES = 512 * 1024;

/** WebP when the browser can encode it, PNG when it cannot. Both are accepted by the API. */
export const SNAPSHOT_QUALITY = 0.94;
export const THUMBNAIL_QUALITY = 0.9;
const SNAPSHOT_FALLBACK_QUALITY = 0.78;

export interface SnapshotCapture {
  snapshot_t: number;
  snapshot_data_url: string;
  thumbnail_data_url: string;
}

/** Anything that exposes the frozen generator's `renderFrame` (gen-v1 module from registry.js). */
export interface SnapshotGenerator {
  renderFrame: (p: unknown, recipe: unknown, tSeconds: number, dims: { width: number; height: number }) => void;
}

/**
 * Painted time is always whole milliseconds, so `snapshot_t` carries exactly 3 decimals and the
 * stored frame can be reproduced to the same millisecond on replay.
 */
export function roundSnapshotTime(tSeconds: number): number {
  if (!Number.isFinite(tSeconds) || tSeconds <= 0) return 0;
  const rounded = Math.round(tSeconds * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Approximate decoded byte length of a base64 data URL (mirrors the server's pre-decode check). */
export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const base64 = dataUrl.slice(comma + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/**
 * Paint one frame into a fresh canvas of `width` x `height`. The engine only touches
 * `p.drawingContext` (see README, "The renderer touches only p.drawingContext"), so a stub with
 * a 2D context paints exactly what the live p5 canvas paints at the same `tSeconds`.
 */
export function renderFrameToCanvas(
  generator: SnapshotGenerator,
  recipe: unknown,
  tSeconds: number,
  width: number,
  height: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('snapshot: 2D canvas context unavailable');
  generator.renderFrame({ drawingContext: ctx }, recipe, roundSnapshotTime(tSeconds), { width, height });
  return canvas;
}

export function encodeCanvas(canvas: HTMLCanvasElement, quality: number): string {
  const webp = canvas.toDataURL('image/webp', quality);
  if (webp.startsWith('data:image/webp')) return webp;
  return canvas.toDataURL('image/png');
}

function encodeWithinCap(canvas: HTMLCanvasElement, quality: number, maxBytes: number): string {
  const url = encodeCanvas(canvas, quality);
  if (url.startsWith('data:image/webp') && estimateDataUrlBytes(url) > maxBytes) {
    return canvas.toDataURL('image/webp', SNAPSHOT_FALLBACK_QUALITY);
  }
  return url;
}

/**
 * Capture the frame at `tSeconds`: the 4:5 full snapshot (800x1000) and the 384x480 thumbnail,
 * both as PNG/WebP data URLs, plus the `snapshot_t` the frame was painted at.
 */
export function captureFrame(generator: SnapshotGenerator, recipe: unknown, tSeconds: number): SnapshotCapture {
  const snapshot_t = roundSnapshotTime(tSeconds);
  const full = renderFrameToCanvas(generator, recipe, snapshot_t, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT);
  const snapshot_data_url = encodeWithinCap(full, SNAPSHOT_QUALITY, SNAPSHOT_MAX_BYTES);

  const thumb = document.createElement('canvas');
  thumb.width = THUMBNAIL_WIDTH;
  thumb.height = THUMBNAIL_HEIGHT;
  const thumbCtx = thumb.getContext('2d');
  if (!thumbCtx) throw new Error('snapshot: 2D canvas context unavailable for the thumbnail');
  thumbCtx.imageSmoothingEnabled = true;
  thumbCtx.imageSmoothingQuality = 'high';
  thumbCtx.drawImage(full, 0, 0, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT);
  const thumbnail_data_url = encodeWithinCap(thumb, THUMBNAIL_QUALITY, THUMBNAIL_MAX_BYTES);

  return { snapshot_t, snapshot_data_url, thumbnail_data_url };
}
