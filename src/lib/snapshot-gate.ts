// Moment — the replay snapshot compatibility gate (design-spec §6; PLAN "Snapshots compare pass
// threshold for the nightly job: mean absolute pixel difference under 2% AND palette hash").
//
// Live replay is only revealed after the frame that `renderFrame` paints at the stored
// `snapshot_t` matches the stored snapshot the visitor can already see. Both sides are the same
// 800x1000 sRGB buffer: the rendered one comes from a plain 2D canvas (`renderFrameToCanvas`),
// the stored one is the `full.webp` the public `snapshots` bucket serves. Supabase answers
// `access-control-allow-origin: *`, so those pixels are readable from our origin.
//
// The stored copy is a lossy WebP (quality 0.94), so the difference is small but never exactly
// zero — hence a threshold, not an equality check. The math lives here (and not inside the
// component) so `tests/snapshot-gate.test.mjs` can exercise the exact function the browser runs.

/** Mean absolute RGB difference (normalised 0..1) a frame may differ from its snapshot. */
export const SNAPSHOT_DIFF_THRESHOLD = 0.02;

/**
 * Mean absolute difference over the RGB channels of two RGBA byte buffers, normalised to 0..1
 * (0 = identical, 1 = pure black against pure white). Alpha is ignored; a size mismatch is a
 * failed comparison, not a small one.
 */
export function meanAbsDiffNormalized(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 1;
  const pixels = Math.floor(a.length / 4);
  if (pixels === 0) return 1;
  let sum = 0;
  for (let i = 0, end = pixels * 4; i < end; i += 4) {
    const dr = a[i] - b[i];
    const dg = a[i + 1] - b[i + 1];
    const db = a[i + 2] - b[i + 2];
    sum += (dr < 0 ? -dr : dr) + (dg < 0 ? -dg : dg) + (db < 0 ? -db : db);
  }
  return sum / (pixels * 3 * 255);
}

export interface StoredFrameComparison {
  ok: boolean;
  /** Normalised mean absolute difference (0..1); 1 when the comparison could not run. */
  diff: number;
  /** Plain-language reason when `ok` is false. */
  reason: string | null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Compare a freshly rendered 800x1000 frame against the stored snapshot at `snapshotUrl`.
 * Browser only: needs `fetch`, `createImageBitmap` and a 2D canvas.
 */
export async function compareWithStoredSnapshot(
  rendered: HTMLCanvasElement,
  snapshotUrl: string,
): Promise<StoredFrameComparison> {
  const width = rendered.width;
  const height = rendered.height;
  const ctx = rendered.getContext('2d');
  if (!ctx || width === 0 || height === 0) {
    return { ok: false, diff: 1, reason: 'the rendered frame has no pixels to compare' };
  }

  const renderedData = ctx.getImageData(0, 0, width, height).data;

  let bitmap: ImageBitmap;
  try {
    const response = await fetch(snapshotUrl, { mode: 'cors', credentials: 'omit', cache: 'force-cache' });
    if (!response.ok) {
      return { ok: false, diff: 1, reason: `the saved snapshot could not be loaded (${response.status})` };
    }
    bitmap = await createImageBitmap(await response.blob());
  } catch (error) {
    return { ok: false, diff: 1, reason: `the saved snapshot could not be loaded (${describe(error)})` };
  }

  try {
    const stored = document.createElement('canvas');
    stored.width = width;
    stored.height = height;
    const storedCtx = stored.getContext('2d');
    if (!storedCtx) {
      return { ok: false, diff: 1, reason: 'a 2D canvas context is unavailable' };
    }
    storedCtx.drawImage(bitmap, 0, 0, width, height);
    const storedData = storedCtx.getImageData(0, 0, width, height).data;
    const diff = meanAbsDiffNormalized(renderedData, storedData);
    if (diff > SNAPSHOT_DIFF_THRESHOLD) {
      return {
        ok: false,
        diff,
        reason: `the replay differs from the saved snapshot by ${(diff * 100).toFixed(2)}%`,
      };
    }
    return { ok: true, diff, reason: null };
  } finally {
    if (typeof bitmap.close === 'function') bitmap.close();
  }
}
