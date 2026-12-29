'use client';

// Moment — `/board`: the public gallery of posted moments (design-spec §6).
//
// Newest sequence first from `GET /api/moments` (24 per page, `Load more` while the API hands
// back a cursor). Every card is the stored 384x480 thumbnail on a reserved 4:5 matte slot, the
// ownership stamp, rare-trait badges, the message text, `View moment` and `Report`. Tapping the
// thumbnail plays that ONE moment live (`ReplayPlayer`): at most one live canvas + audio graph
// exists here, a second tap on another card stops the first, and playback stops when the card
// scrolls out of view, the report dialog opens, or the page is left.

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { OwnershipStamp } from '@/components/OwnershipStamp';
import { RareBadges } from '@/components/RareBadges';
import { ReplayPlayer } from '@/components/ReplayPlayer';
import { ReportButton } from '@/components/ReportButton';
import { SiteHeader } from '@/components/SiteHeader';
import { VendorScripts } from '@/components/VendorScripts';
import { useMutedPreference } from '@/lib/use-muted';
import type { PublicMoment } from '@/lib/types';

const PAGE_SIZE = 24;

type LoadState = 'loading' | 'ready' | 'error';

interface MomentsResponse {
  moments?: PublicMoment[];
  next_cursor?: number | null;
}

export default function BoardPage() {
  const [moments, setMoments] = useState<PublicMoment[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [muted, toggleMute] = useMutedPreference();
  const requestRef = useRef(0);

  const loadPage = useCallback(async (cursor: number | null) => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    if (cursor === null) {
      setLoadState('loading');
      setMoreFailed(false);
    } else {
      setLoadingMore(true);
      setMoreFailed(false);
    }

    try {
      const query = `limit=${PAGE_SIZE}${cursor === null ? '' : `&cursor=${cursor}`}`;
      const response = await fetch(`/api/moments?${query}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`moments ${response.status}`);
      const payload = (await response.json()) as MomentsResponse;
      if (requestId !== requestRef.current) return;

      const list = Array.isArray(payload.moments) ? payload.moments : [];
      setMoments((current) => {
        if (cursor === null) return list;
        const seen = new Set(current.map((moment) => moment.id));
        return [...current, ...list.filter((moment) => !seen.has(moment.id))];
      });
      setNextCursor(typeof payload.next_cursor === 'number' ? payload.next_cursor : null);
      setLoadState('ready');
    } catch {
      if (requestId !== requestRef.current) return;
      if (cursor === null) setLoadState('error');
      else setMoreFailed(true);
    } finally {
      if (requestId === requestRef.current) setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void loadPage(null);
  }, [loadPage]);

  // Leaving the page releases the live graph.
  useEffect(() => {
    const stop = () => setPlayingId(null);
    window.addEventListener('pagehide', stop);
    return () => window.removeEventListener('pagehide', stop);
  }, []);

  // A card that scrolls fully out of view stops playing.
  useEffect(() => {
    if (!playingId) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const card = document.querySelector(`[data-moment-id="${playingId}"]`);
    if (!card) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            setPlayingId((current) => (current === playingId ? null : current));
          }
        }
      },
      { threshold: 0 },
    );
    observer.observe(card);
    return () => observer.disconnect();
  }, [playingId]);

  const handleTogglePlay = useCallback((id: string) => {
    setPlayingId((current) => (current === id ? null : id));
  }, []);

  const handleReportOpen = useCallback(() => {
    setPlayingId(null);
  }, []);

  const handleHidden = useCallback((id: string) => {
    setPlayingId((current) => (current === id ? null : current));
    setMoments((current) => current.filter((moment) => moment.id !== id));
  }, []);

  return (
    <>
      <VendorScripts />
      <div className="shell">
        <SiteHeader muted={muted} onToggleMute={toggleMute} current="board" />

        <main>
          <div className="page-head">
            <h1 className="page-title">Board</h1>
            <p className="page-lead">Posted moments. Choose one to replay it.</p>
          </div>

          {loadState === 'loading' ? (
            <ul className="board-grid" aria-hidden="true" data-board-loading="1">
              {[0, 1, 2].map((slot) => (
                <li key={slot}>
                  <div className="board-placeholder" />
                </li>
              ))}
            </ul>
          ) : null}

          {loadState === 'error' ? (
            <div className="board-message" role="alert">
              <p className="board-message-text">The board couldn’t load.</p>
              <button type="button" className="text-button" onClick={() => void loadPage(null)}>
                Retry
              </button>
            </div>
          ) : null}

          {loadState === 'ready' && moments.length === 0 ? (
            <div className="board-message">
              <p className="board-message-text">No moments have been posted yet.</p>
              <Link className="text-link" href="/">
                Make a moment
              </Link>
            </div>
          ) : null}

          {moments.length > 0 ? (
            <ul className="board-grid" data-board-grid="1">
              {moments.map((moment) => (
                <li key={moment.id} className="board-card" data-moment-id={moment.id}>
                  <ReplayPlayer
                    moment={moment}
                    variant="card"
                    playing={playingId === moment.id}
                    muted={muted}
                    onTogglePlay={() => handleTogglePlay(moment.id)}
                    onStop={() => setPlayingId((current) => (current === moment.id ? null : current))}
                  />
                  <div className="card-meta">
                    <OwnershipStamp stamp={moment.stamp} flags={moment.flags} />
                    <RareBadges flags={moment.flags} />
                    <p className="card-message">{moment.raw_inputs.message}</p>
                    <div className="utility-row">
                      <Link className="text-link" href={`/m/${moment.id}`} prefetch={false}>
                        View moment
                      </Link>
                      <ReportButton
                        momentId={moment.id}
                        stamp={moment.stamp}
                        onOpen={handleReportOpen}
                        onHidden={() => handleHidden(moment.id)}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}

          {loadState === 'ready' && nextCursor !== null ? (
            <div className="load-more">
              <button
                type="button"
                className="cta"
                aria-busy={loadingMore ? true : undefined}
                aria-disabled={loadingMore ? true : undefined}
                onClick={() => {
                  if (loadingMore) return;
                  void loadPage(nextCursor);
                }}
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
              {moreFailed ? (
                <p className="post-error" role="alert">
                  The board couldn’t load. Try again.
                </p>
              ) : null}
            </div>
          ) : null}
        </main>
      </div>
    </>
  );
}
