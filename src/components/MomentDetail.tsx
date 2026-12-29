'use client';

// Moment — `/m/[id]` body: one posted moment (design-spec §6).
//
// Stored full snapshot first, stamp and rare badges beneath, then the `Play live replay` toggle,
// `Copy share link` and `Report` on a utility row. Under them the ten stored explanations, read
// only. Everything is derived from the frozen record the server handed in: the summary comes from
// `getGenerator(version).buildRecipe(raw_inputs)` on the server, the replay from the same recipe
// in the browser — nothing is re-fetched (no weather, no geo headers, no clock).

import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';

import { ExplanationEditor } from '@/components/ExplanationEditor';
import { OwnershipStamp } from '@/components/OwnershipStamp';
import { RareBadges } from '@/components/RareBadges';
import { ReplayPlayer, type ReplayPlayerHandle } from '@/components/ReplayPlayer';
import { ReportButton } from '@/components/ReportButton';
import { SiteHeader } from '@/components/SiteHeader';
import { VendorScripts } from '@/components/VendorScripts';
import { useMutedPreference } from '@/lib/use-muted';
import { isTrustedInput } from '@/lib/trusted-input';
import type { ExplanationRow, PublicMoment, SoundExplanation } from '@/lib/types';

interface MomentDetailProps {
  moment: PublicMoment;
  /** The stored explanation rows, computed on the server from this moment's generator version. */
  explanations: ExplanationRow[] | null;
  /** v1.1.0 sound row (lane + weights); null on v1.0.0 records. */
  sound?: SoundExplanation | null;
}

export function MomentDetail({ moment, explanations, sound = null }: MomentDetailProps) {
  const [muted, toggleMute] = useMutedPreference();
  const [playing, setPlaying] = useState(false);
  const [hiddenNow, setHiddenNow] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const replayRef = useRef<ReplayPlayerHandle | null>(null);

  const copyShareLink = useCallback(async () => {
    const url = typeof window === 'undefined' ? '' : window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setAnnouncement('Link copied.');
    } catch {
      setAnnouncement('Copy the link from the address bar.');
    }
  }, []);

  if (hiddenNow) {
    return (
      <>
        <VendorScripts />
        <div className="shell">
          <SiteHeader muted={muted} onToggleMute={toggleMute} current="board" />
          <main>
            <div className="page-head">
              <h1 className="page-title">This moment isn’t available.</h1>
              <Link className="text-link" href="/board">
                Back to board
              </Link>
            </div>
          </main>
        </div>
      </>
    );
  }

  return (
    <>
      <VendorScripts />
      <div className="shell">
        <SiteHeader muted={muted} onToggleMute={toggleMute} current="board" />

        <main>
          <div className="page-head">
            <h1 className="page-title">Posted moment</h1>
            <Link className="text-link back-link" href="/board">
              Back to board
            </Link>
          </div>

          <ReplayPlayer
            ref={replayRef}
            moment={moment}
            variant="detail"
            playing={playing}
            muted={muted}
            onTogglePlay={() => setPlaying((current) => !current)}
            onStop={() => setPlaying(false)}
          />

          <div className="detail-meta">
            <OwnershipStamp stamp={moment.stamp} flags={moment.flags} />
            <RareBadges flags={moment.flags} />
            <div className="utility-row">
              <button
                type="button"
                className="text-button"
                aria-pressed={playing}
                data-live-replay="1"
                onClick={(event) => {
                  // Only a real click is a gesture: a script-dispatched click changes nothing and
                  // starts no audio (src/lib/trusted-input.ts).
                  if (!isTrustedInput(event)) return;
                  // The tap is the autoplay gesture: prime the score before `playing` flips so the
                  // audio context resumes inside this trusted event path, not after the gate waits.
                  if (!playing) replayRef.current?.primeFromTap();
                  setPlaying((current) => !current);
                }}
              >
                {playing ? 'Stop live replay' : 'Play live replay'}
              </button>
              <button type="button" className="text-button" data-copy-link="1" onClick={() => void copyShareLink()}>
                Copy share link
              </button>
              <ReportButton
                momentId={moment.id}
                stamp={moment.stamp}
                onOpen={() => setPlaying(false)}
                onHidden={() => setHiddenNow(true)}
              />
            </div>
          </div>

          <ExplanationEditor
            explanations={explanations}
            sound={sound}
            mode="summary"
            message={moment.raw_inputs.message}
            summaryHeading="visible"
            lead="Recorded when this moment was posted."
          />

          <p className="visually-hidden" role="status" aria-live="polite">
            {announcement}
          </p>
        </main>
      </div>
    </>
  );
}

export default MomentDetail;
