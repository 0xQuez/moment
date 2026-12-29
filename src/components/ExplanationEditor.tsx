'use client';

// Moment — the inline Explanation/Editor (design-spec §5: "One editor, one draft, ten rows").
//
// `mode="draft"` renders the frame-zero message textarea first (the Personal group: Message +
// Typing rhythm, stage width), then the slot the page uses for the Pause control and clock test,
// then the eight World rows as `Input -> Current value -> Felt effect` with a permanent `Locked`
// chip. `mode="summary"` renders the same ten rows read-only (stored values, no edit controls).
//
// The textarea is uncontrolled: the page reads its value through `messageRef` so typing before
// hydration, undo history and IME composition all survive. Editing the message re-records the
// typing rhythm in the same box (PLAN Q13) — there are no rhythm sliders.

import type { ReactNode, RefObject } from 'react';

import { RareBadges } from '@/components/RareBadges';
import { MESSAGE_MAX_CODE_POINTS, codePointCount } from '@/lib/rhythm';
import type { ExplanationRow, RareFlags, SoundExplanation } from '@/lib/types';

const WORLD_WEATHER_KEYS = ['time_of_day', 'temperature_c', 'cloud_cover_pct', 'rain_mm', 'wind_kph'];
const WORLD_PLACE_KEYS = ['city', 'moon_phase', 'season', 'device_type'];

export interface ExplanationEditorProps {
  /** The recipe's canonical ten rows; null until the world has loaded and a recipe exists. */
  explanations: ExplanationRow[] | null;
  /** v1.1.0: the sound-lane row (lane name + every input's weight and contribution). */
  sound?: SoundExplanation | null;
  mode: 'draft' | 'summary';
  /** Draft: live message text (mirrors the textarea). Summary: the stored message. */
  message: string;
  messageRef?: RefObject<HTMLTextAreaElement | null>;
  onMessageInput?: (value: string, inputType?: string) => void;
  onMessageFocus?: () => void;
  onMessageBlur?: () => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: (value: string) => void;
  /** Draft only: editing is paused while the post is in flight or after it is frozen. */
  editLocked?: boolean;
  invalid?: boolean;
  describedBy?: string;
  /** Draft only: controls rendered between the Personal group and the World rows. */
  controls?: ReactNode;
  /** Draft only: rare-trait badges derived from the inputs (first-of-day is server-confirmed). */
  badges?: RareFlags | null;
  /** Shows "Showing estimated weather." under the World rows when the reading was the fallback. */
  weatherFallback?: boolean;
  /** Draft only: whether the below-the-field controls have been revealed (they fade in last). */
  revealed?: boolean;
  /** Summary only: `/` keeps the heading visually hidden; `/m/[id]` shows it as a section title. */
  summaryHeading?: 'hidden' | 'visible';
  /** Summary only: lead line under the heading (e.g. `Recorded when this moment was posted.`). */
  lead?: string;
}

function WorldRow({ row, chip }: { row: ExplanationRow; chip?: string }) {
  return (
    <div className="erow" data-key={row.key}>
      <dt className="erow-label">
        <span>{row.label}</span>
        {chip ? <span className="chip chip--locked">{chip}</span> : null}
      </dt>
      <dd className="erow-value">{row.valueLabel}</dd>
      <dd className="erow-effect">{row.effectText}</dd>
    </div>
  );
}

/**
 * The v1.1.0 sound row: the lane the record plays and every input's weight and contribution to
 * that pick, exactly as `selectSoundLane()` computes them. Rendered in draft and summary modes;
 * v1.0.0 records have no `sound` and never see this block.
 */
function SoundRow({ sound }: { sound: SoundExplanation }) {
  return (
    <div className="erow erow--sound" data-key="sound">
      <dt className="erow-label">
        <span>{sound.label}</span>
      </dt>
      <dd className="erow-value erow-value--lane" data-sound-lane={sound.lane}>
        {sound.laneLabel}
      </dd>
      <dd className="erow-effect">{sound.effectText}</dd>
      <dd className="erow-sound-contributions">
        <ul className="sound-contributions" aria-label="Sound lane weights">
          {sound.contributions.map((entry) => (
            <li key={entry.key} data-sound-input={entry.key}>
              <span className="sound-input-label">{entry.label}</span>
              <span className="sound-input-detail">{entry.detail}</span>
            </li>
          ))}
        </ul>
        <p className="sound-dwell" data-sound-dwell="1">
          {sound.dwellText}
        </p>
      </dd>
    </div>
  );
}

export function ExplanationEditor({
  explanations,
  sound = null,
  mode,
  message,
  messageRef,
  onMessageInput,
  onMessageFocus,
  onMessageBlur,
  onCompositionStart,
  onCompositionEnd,
  editLocked = false,
  invalid = false,
  describedBy,
  controls,
  badges,
  weatherFallback = false,
  revealed = true,
  summaryHeading = 'hidden',
  lead,
}: ExplanationEditorProps) {
  const rows = explanations ?? [];
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const messageRow = byKey.get('message');
  const rhythmRow = byKey.get('rhythm');

  if (mode === 'summary') {
    return (
      <section className="summary-section" aria-labelledby="what-shaped-heading">
        <h2
          className={summaryHeading === 'visible' ? 'section-title' : 'visually-hidden'}
          id="what-shaped-heading"
        >
          What shaped this moment
        </h2>
        {lead ? <p className="world-lead">{lead}</p> : null}
        <dl className="erow-list">
          {rows.map((row) => (
            <div className="erow erow--summary" key={row.key} data-key={row.key}>
              <dt className="erow-label">
                <span>{row.label}</span>
              </dt>
              <dd className={row.key === 'message' ? 'erow-value erow-value--message' : 'erow-value'}>
                {row.key === 'message' ? message || row.valueLabel : row.valueLabel}
              </dd>
              <dd className="erow-effect">{row.effectText}</dd>
            </div>
          ))}
          {sound ? <SoundRow sound={sound} /> : null}
        </dl>
      </section>
    );
  }

  const weatherRows = WORLD_WEATHER_KEYS.map((key) => byKey.get(key)).filter((row): row is ExplanationRow => !!row);
  const placeRows = WORLD_PLACE_KEYS.map((key) => byKey.get(key)).filter((row): row is ExplanationRow => !!row);
  const charCount = codePointCount(message);

  return (
    <div className="editor">
      <h2 className="visually-hidden" id="what-shaped-heading">
        What shaped this moment
      </h2>

      {/* Personal group — stage width, directly below the art. Never fades or moves. */}
      <div className="personal">
        <div className="field">
          <div className="field-label-row">
            <label className="field-label" htmlFor="moment-message">
              Your message
            </label>
            <span className="chip chip--edit" data-chip="editable">
              Editable
            </span>
          </div>
          <textarea
            id="moment-message"
            ref={messageRef}
            className="message-input"
            rows={1}
            placeholder="Write a short message"
            readOnly={editLocked}
            aria-describedby={describedBy}
            aria-invalid={invalid ? true : undefined}
            autoComplete="off"
            enterKeyHint="done"
            onInput={(event) => {
              const native = event.nativeEvent as InputEvent;
              // Provisional IME text is not a committed change; the input after compositionend is.
              if (native.isComposing) return;
              onMessageInput?.(event.currentTarget.value, native.inputType);
            }}
            onFocus={() => onMessageFocus?.()}
            onBlur={() => onMessageBlur?.()}
            onCompositionStart={() => onCompositionStart?.()}
            onCompositionEnd={(event) => onCompositionEnd?.(event.currentTarget.value)}
          />
          <div className="message-meta">
            <span className="message-counter" id="message-counter">
              {charCount}/{MESSAGE_MAX_CODE_POINTS}
            </span>
            <span className="message-effect" id="message-effect">
              {messageRow?.effectText}
            </span>
          </div>
        </div>

        <dl className="erow-list erow-list--personal reveal-fade" data-revealed={revealed ? '1' : '0'}>
          <div className="erow erow--personal" data-key="rhythm">
            <dt className="erow-label">
              <span>Typing rhythm</span>
              <span className="chip chip--edit" data-chip="rhythm">
                Edit by typing
              </span>
            </dt>
            <dd className="erow-value">{rhythmRow?.valueLabel ?? 'Steady pulse'}</dd>
            <dd className="erow-effect">
              {rhythmRow?.effectText} <span className="erow-help">Edit your message to record a new rhythm.</span>
            </dd>
          </div>
        </dl>

        {controls && controls !== null ? (
          <div className="personal-controls reveal-fade" data-revealed={revealed ? '1' : '0'}>
            {controls}
          </div>
        ) : null}
      </div>

      {/* World rows — editor width. */}
      <section
        className="world-section reveal-fade"
        data-revealed={revealed ? '1' : '0'}
        aria-labelledby="world-inputs-heading"
      >
        <h3 className="world-heading" id="world-inputs-heading">
          World inputs
        </h3>
        <p className="world-lead">These are captured when your moment begins.</p>
        <dl className="erow-list" aria-label="Time and weather">
          {weatherRows.map((row) => (
            <WorldRow key={row.key} row={row} chip="Locked" />
          ))}
        </dl>
        <hr className="world-divider" />
        <dl className="erow-list" aria-label="Place and sky">
          {placeRows.map((row) => (
            <WorldRow key={row.key} row={row} chip="Locked" />
          ))}
        </dl>
        {weatherFallback ? <p className="world-note">Showing estimated weather.</p> : null}
        {sound ? (
          <dl className="erow-list erow-list--sound" aria-label="Sound">
            <SoundRow sound={sound} />
          </dl>
        ) : null}
        <RareBadges flags={badges} includeFirstOfDay={false} />
      </section>
    </div>
  );
}

export default ExplanationEditor;
