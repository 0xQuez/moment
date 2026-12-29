'use client';

// Moment — the `?clock=` debug slider (design-spec §5, Clock test; `/` only).
//
// Present only while the clock test is on (a `clock` query parameter exists in the URL, even
// empty or invalid). The native range control is 0.0-24.0 in 0.1-hour steps and shows the
// 24-hour label (24.0 reads "24:00 local" and renders hour 0). Scrubbing only previews: the page
// updates the hour, the label and the midnight flag live and never re-fetches the world.

interface ClockSliderProps {
  hour: number;
  onChange: (hour: number) => void;
  onExit: () => void;
}

/** `{hh}:{mm} local` in 24-hour time; 24.0 is kept as `24:00 local`. */
export function formatClockLabel24(hours: number): string {
  const safe = Number.isFinite(hours) ? Math.min(24, Math.max(0, hours)) : 0;
  const totalMinutes = Math.round(safe * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} local`;
}

export function ClockSlider({ hour, onChange, onExit }: ClockSliderProps) {
  const id = 'clock-test-range';
  return (
    <div className="clock-test" data-clock-test="on">
      <div className="clock-test-row">
        <label className="field-label" htmlFor={id}>
          Local clock
        </label>
        <input
          id={id}
          className="clock-range"
          type="range"
          min="0"
          max="24"
          step="0.1"
          value={hour}
          onChange={(event) => onChange(Number(event.currentTarget.value))}
        />
        <output className="clock-output" htmlFor={id}>
          {formatClockLabel24(hour)}
        </output>
      </div>
      <div className="clock-test-row clock-test-row--status">
        <p className="clock-status" role="status">
          Clock test is on. Exit to post with your actual local time.
        </p>
        <button type="button" className="text-button" onClick={onExit}>
          Exit clock test
        </button>
      </div>
    </div>
  );
}

export default ClockSlider;
