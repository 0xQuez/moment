'use client';

// Moment — the frame-zero vinyl record (design-spec §4).
//
// A JSRF-inspired record drawn as inline SVG (no image, no font, no CDN): outer disc, eight
// grooves, two cut arcs, label disc with a clipped cut stripe and an offset four-square catalog
// mark, spindle on top. It is decorative (`aria-hidden`); the status line next to it is real
// text in a polite status region. The page's `data-stage` attribute drives the reveal exit
// (records scales to .87 and fades during 280-960 ms); this component owns only the turning.

export type LoaderStatus = 'loading' | 'slow' | 'error';

const GROOVE_RADII = [38, 43, 48, 53, 58, 63, 68, 72];
const CENTER = 80;

/** SVG arc path from `startDeg` sweeping `sweepDeg` degrees clockwise around (cx, cy). */
function arcPath(cx: number, cy: number, r: number, startDeg: number, sweepDeg: number): string {
  const a0 = (startDeg * Math.PI) / 180;
  const a1 = ((startDeg + sweepDeg) * Math.PI) / 180;
  const x0 = cx + r * Math.cos(a0);
  const y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1);
  const y1 = cy + r * Math.sin(a1);
  const largeArc = Math.abs(sweepDeg) > 180 ? 1 : 0;
  const sweepFlag = sweepDeg >= 0 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweepFlag} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export function VinylRecord({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 160 160"
      role="presentation"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id="moment-vinyl-label-clip">
          <circle cx={CENTER} cy={CENTER} r="26" />
        </clipPath>
      </defs>
      <g className="vinyl-rotor">
        {/* outer disc + 1 px edge */}
        <circle cx={CENTER} cy={CENTER} r="76" fill="var(--vinyl)" stroke="var(--vinyl-edge)" strokeWidth="1" />
        {/* eight concentric grooves */}
        {GROOVE_RADII.map((r) => (
          <circle
            key={r}
            cx={CENTER}
            cy={CENTER}
            r={r}
            fill="none"
            stroke="var(--vinyl-groove)"
            strokeWidth="0.75"
            opacity="0.58"
          />
        ))}
        {/* two cut arcs: 52 deg at r=66 from -55 deg, 26 deg at r=57 from 138 deg */}
        <path d={arcPath(CENTER, CENTER, 66, -55, 52)} fill="none" stroke="var(--vinyl-groove)" strokeWidth="1.5" opacity="0.88" />
        <path d={arcPath(CENTER, CENTER, 57, 138, 26)} fill="none" stroke="var(--vinyl-groove)" strokeWidth="1.5" opacity="0.88" />
        {/* label disc */}
        <circle cx={CENTER} cy={CENTER} r="26" fill="var(--vinyl-label)" />
        {/* 6 px cut stripe through the label centre at -25 deg */}
        <g clipPath="url(#moment-vinyl-label-clip)">
          <rect
            x={CENTER - 3}
            y={CENTER - 30}
            width="6"
            height="60"
            fill="var(--vinyl-label-ink)"
            transform={`rotate(-25 ${CENTER} ${CENTER})`}
          />
        </g>
        {/* offset four-square catalog mark, upper half: 2 px squares, 2 px gaps */}
        <rect x="66" y="61" width="2" height="2" fill="var(--vinyl-label-ink)" />
        <rect x="70" y="61" width="2" height="2" fill="var(--vinyl-label-ink)" />
        <rect x="66" y="65" width="2" height="2" fill="var(--vinyl-label-ink)" />
        <rect x="70" y="65" width="2" height="2" fill="var(--vinyl-label-ink)" />
        {/* spindle */}
        <circle cx={CENTER} cy={CENTER} r="3.5" fill="var(--vinyl)" />
      </g>
    </svg>
  );
}

interface VinylLoaderProps {
  status: LoaderStatus;
  onRetry?: () => void;
}

/**
 * The loader layer that sits over the matte frame from frame 0: the record, a solid-matte status
 * backplate and, only when loading is slow or failed, a Retry button in the same frame.
 */
export function VinylLoader({ status, onRetry }: VinylLoaderProps) {
  const message =
    status === 'error'
      ? 'Your moment couldn’t load.'
      : status === 'slow'
        ? 'This is taking longer than usual.'
        : 'Making your moment…';

  return (
    <div className="vinyl-layer">
      <VinylRecord className="vinyl-svg" />
      <p className="vinyl-status" role="status" aria-live="polite">
        {message}
      </p>
      {status !== 'loading' && onRetry ? (
        <button type="button" className="quiet-button" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}
