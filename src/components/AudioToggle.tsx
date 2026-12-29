'use client';

// Moment — the one global mute control (design-spec §5, Mute).
//
// A 44 x 44 px target with a 20 px inline speaker / crossed-speaker glyph (no icon CDN). The
// accessible name stays "Mute sound"; `aria-pressed` is true while muted and the tooltip says
// what the click will do. State + localStorage persistence live with the page (`moment_muted`).
//
// The click event is handed to `onToggle` unchanged: unmuting is an audio activation entry point,
// so the owner of the score has to see whether the click was a real one (src/lib/trusted-input.ts).

import type { MouseEvent } from 'react';

interface AudioToggleProps {
  muted: boolean;
  onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
}

export function AudioToggle({ muted, onToggle }: AudioToggleProps) {
  return (
    <button
      type="button"
      className="audio-toggle"
      aria-pressed={muted}
      aria-label="Mute sound"
      title={muted ? 'Unmute sound' : 'Mute sound'}
      data-muted={muted ? 'true' : 'false'}
      onClick={onToggle}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M4 9.5h3.4L11.6 6v12l-4.2-3.5H4z" />
        {muted ? (
          <path d="M15.6 9.4l4.8 5.2m0-5.2l-4.8 5.2" />
        ) : (
          <>
            <path d="M15.2 9.1a4.2 4.2 0 0 1 0 5.8" />
            <path d="M17.9 6.4a8 8 0 0 1 0 11.2" />
          </>
        )}
      </svg>
    </button>
  );
}

export default AudioToggle;
