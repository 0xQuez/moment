// Moment — 404 (design-spec §6: a missing or hidden moment is `This moment isn't available.`
// plus `Back to board`; a stale share link must never silently show a different moment).

import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Moment isn’t available',
};

export default function NotFound() {
  return (
    <div className="shell">
      <header className="site-header">
        <Link href="/" className="wordmark">
          Moment
        </Link>
      </header>
      <main>
        <div className="page-head">
          <h1 className="page-title">This moment isn’t available.</h1>
          <Link className="text-link" href="/board">
            Back to board
          </Link>
        </div>
      </main>
    </div>
  );
}
