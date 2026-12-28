'use client';

// Moment — the reusable 4:5 artwork canvas (design-spec §3; used on `/`, `/board`, `/m/[id]`).
//
// One p5 instance paints the frozen generator's `renderFrame(p, recipe, tSeconds, dims)` into a
// fixed 800x1000 backing buffer (the logical canvas size), so device pixel ratio cannot change a
// single pixel. Visual time is whole milliseconds: `tSeconds` is always the millisecond-rounded
// value, which is what `captureAtCurrentTime()` records as `snapshot_t`.
//
// Modes:
//   live      — advances `t` from 0 while `paused` is false (the page pauses it during the reveal)
//   fixed     — `fixedTimeSeconds` holds one stored frame (replay / posted snapshot)
//   reduced   — the page simply keeps `paused` true until the visitor presses Resume motion
//
// `window.__MOMENT_DEBUG__` carries { seed, paletteHash, generatorVersion, tSeconds } for the
// automated checks.

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';

import { getGenerator } from '@/engine/registry.js';
import { captureFrame, roundSnapshotTime, type SnapshotCapture } from '@/lib/snapshot';
import type { Recipe } from '@/lib/types';
import { loadVendor } from '@/lib/vendor-client';

/** The logical canvas size from gen-v1 (4:5, the same size every snapshot is captured at). */
export const CANVAS_WIDTH = 800;
export const CANVAS_HEIGHT = 1000;

export interface MomentCanvasHandle {
  /** Capture the frame currently on screen: its time plus the 4:5 full image and thumbnail. */
  captureAtCurrentTime: () => SnapshotCapture | null;
  /** The painted time of the frame on screen (seconds, 3 decimals). */
  getTimeSeconds: () => number;
}

export interface MomentCanvasProps {
  recipe: Recipe | null;
  paused?: boolean;
  fixedTimeSeconds?: number | null;
  /**
   * Live mode only: the visual time to start advancing from. Replay starts at the stored
   * `snapshot_t` so a live replay continues from the frame the snapshot was captured at.
   */
  startTimeSeconds?: number | null;
  onFirstFrame?: () => void;
  onError?: (message: string) => void;
  debug?: boolean;
  label?: string;
}

interface EngineState {
  // p5 instance (untyped: the vendored bundle ships no module types we import here).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  p: any;
  disposed: boolean;
  tMs: number;
  lastNow: number | null;
  lastT: number;
  dirty: boolean;
  raf: number;
  firstFrame: boolean;
}

export const MomentCanvas = forwardRef<MomentCanvasHandle, MomentCanvasProps>(function MomentCanvas(
  {
    recipe,
    paused = false,
    fixedTimeSeconds = null,
    startTimeSeconds = null,
    onFirstFrame,
    onError,
    debug = true,
    label = 'Your moment',
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const recipeRef = useRef<Recipe | null>(recipe);
  const pausedRef = useRef<boolean>(paused);
  const fixedRef = useRef<number | null>(fixedTimeSeconds);
  const startRef = useRef<number | null>(startTimeSeconds);
  const engineRef = useRef<EngineState | null>(null);
  const markDirtyRef = useRef<() => void>(() => {});
  const onFirstFrameRef = useRef(onFirstFrame);
  const onErrorRef = useRef(onError);
  onFirstFrameRef.current = onFirstFrame;
  onErrorRef.current = onError;

  const hasRecipe = recipe !== null;

  // Refs are synced in a layout effect so a click that follows an input by one tick still
  // captures the newest recipe at the painted time ("commit it before capture at that same time").
  useLayoutEffect(() => {
    recipeRef.current = recipe;
    markDirtyRef.current();
  }, [recipe]);

  useLayoutEffect(() => {
    pausedRef.current = paused;
    markDirtyRef.current();
  }, [paused]);

  useLayoutEffect(() => {
    fixedRef.current = fixedTimeSeconds;
    markDirtyRef.current();
  }, [fixedTimeSeconds]);

  useLayoutEffect(() => {
    startRef.current = startTimeSeconds;
  }, [startTimeSeconds]);

  useEffect(() => {
    if (!hasRecipe) return;
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let engine: EngineState | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let p5Instance: any = null;

    const reportError = (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      onErrorRef.current?.(message);
    };

    const paint = () => {
      if (!engine || engine.disposed) return;
      const p = engine.p;
      const r = recipeRef.current;
      if (!p || !r) return;
      const fixed = fixedRef.current;
      const tSeconds =
        fixed !== null && fixed !== undefined ? roundSnapshotTime(fixed) : Math.round(Math.max(0, engine.tMs)) / 1000;
      try {
        getGenerator(r.generatorVersion).renderFrame(p, r, tSeconds, { width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
      } catch (error) {
        engine.disposed = true;
        reportError(error);
        return;
      }
      engine.lastT = tSeconds;
      if (debug && typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__MOMENT_DEBUG__ = {
          seed: r.seed,
          paletteHash: r.paletteHash,
          generatorVersion: r.generatorVersion,
          tSeconds,
        };
      }
      if (!engine.firstFrame) {
        engine.firstFrame = true;
        onFirstFrameRef.current?.();
      }
    };

    const schedule = () => {
      if (!engine || engine.disposed || engine.raf) return;
      engine.raf = requestAnimationFrame(frame);
    };

    function frame() {
      if (!engine || engine.disposed) return;
      engine.raf = 0;
      const now = performance.now();
      let dirty = engine.dirty;
      engine.dirty = false;
      const fixed = fixedRef.current;
      if (fixed !== null && fixed !== undefined) {
        // Fixed-time replay: hold the stored frame, repaint only when the recipe changes.
        engine.lastNow = null;
      } else if (!pausedRef.current) {
        if (engine.lastNow !== null) engine.tMs += Math.max(0, now - engine.lastNow);
        engine.lastNow = now;
        dirty = true;
      } else {
        engine.lastNow = null;
      }
      if (dirty) paint();
      if (!engine.disposed && fixedRef.current === null && !pausedRef.current) schedule();
    }

    const start = () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const P5 = (window as unknown as { p5?: new (sketch: (p: any) => void, node: HTMLElement, sync?: boolean) => any }).p5;
      if (typeof P5 !== 'function') {
        reportError(new Error('p5 unavailable'));
        return;
      }
      p5Instance = new P5(
        (p) => {
          p.setup = () => {
            // p5 2.x: createCanvas first, then pixelDensity(1) (a pre-canvas density call is ignored).
            p.createCanvas(CANVAS_WIDTH, CANVAS_HEIGHT);
            p.pixelDensity(1);
            p.noLoop();
            // p5 writes inline pixel sizes on the canvas it creates; the frame owns the display
            // size (CSS 100% of the 4:5 stage), the 800x1000 buffer only sets the resolution.
            const canvasElement = container.querySelector('canvas');
            if (canvasElement) {
              canvasElement.style.width = '100%';
              canvasElement.style.height = '100%';
            }
            const created: EngineState = {
              p,
              disposed: false,
              tMs: Math.max(0, Math.round((startRef.current ?? 0) * 1000)),
              lastNow: null,
              lastT: 0,
              dirty: true,
              raf: 0,
              firstFrame: false,
            };
            engine = created;
            engineRef.current = created;
            markDirtyRef.current = () => {
              if (!created.disposed) {
                created.dirty = true;
                schedule();
              }
            };
            paint();
            schedule();
          };
        },
        container,
        true,
      );
    };

    loadVendor('p5')
      .then(() => {
        if (!cancelled && container.isConnected) start();
      })
      .catch((error: unknown) => {
        if (!cancelled) reportError(error);
      });

    return () => {
      cancelled = true;
      if (engine) {
        engine.disposed = true;
        if (engine.raf) cancelAnimationFrame(engine.raf);
        engine.raf = 0;
      }
      if (engineRef.current === engine) engineRef.current = null;
      markDirtyRef.current = () => {};
      if (p5Instance && typeof p5Instance.remove === 'function') {
        try {
          p5Instance.remove();
        } catch {
          // p5 already torn down.
        }
      }
      p5Instance = null;
    };
  }, [hasRecipe, debug]);

  useImperativeHandle(
    ref,
    () => ({
      captureAtCurrentTime() {
        const engine = engineRef.current;
        const r = recipeRef.current;
        if (!engine || engine.disposed || !r) return null;
        const fixed = fixedRef.current;
        const tSeconds = fixed !== null && fixed !== undefined ? roundSnapshotTime(fixed) : engine.lastT;
        try {
          return captureFrame(getGenerator(r.generatorVersion), r, tSeconds);
        } catch (error) {
          onErrorRef.current?.(error instanceof Error ? error.message : String(error));
          return null;
        }
      },
      getTimeSeconds() {
        return engineRef.current?.lastT ?? 0;
      },
    }),
    [],
  );

  return <div className="moment-canvas" ref={containerRef} role="img" aria-label={label} data-moment-canvas="1" />;
});

export default MomentCanvas;
