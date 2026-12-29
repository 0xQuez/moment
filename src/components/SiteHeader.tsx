'use client';

// Moment — the shared page header for `/board` and `/m/[id]` (design-spec §6, "Shared shell").
//
// Wordmark `Moment` links to `/`; `Board` is a plain secondary link with `aria-current="page"`
// on the board; the global mute control sits on the right. `/` keeps its own inline header.

import Link from 'next/link';
import type { MouseEvent } from 'react';

import { AudioToggle } from '@/components/AudioToggle';

interface SiteHeaderProps {
  muted: boolean;
  /** Receives the click event so the toggle can tell a real click from a script-dispatched one. */
  onToggleMute: (event: MouseEvent<HTMLButtonElement>) => void;
  current?: 'board' | null;
}

export function SiteHeader({ muted, onToggleMute, current = null }: SiteHeaderProps) {
  return (
    <header className="site-header">
      <Link href="/" className="wordmark">
        Moment
      </Link>
      <Link href="/board" className="nav-link" aria-current={current === 'board' ? 'page' : undefined}>
        Board
      </Link>
      <span className="header-spacer" />
      <AudioToggle muted={muted} onToggle={onToggleMute} />
    </header>
  );
}

export default SiteHeader;
