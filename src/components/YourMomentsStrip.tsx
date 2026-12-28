// Moment — the revisit strip (design-spec §6, "Your moments"; PLAN Q5).
//
// Shown only when the visitor's anonymous cookie returned visible posts. Every card is the
// STORED thumbnail (384x480, 4:5) plus the stamp — never a live engine re-run, never background
// audio. The link goes to the stored snapshot view at /m/[id]; the heading carries the section
// title so the strip reads as one block in the page.

import Link from 'next/link';

import { THUMBNAIL_HEIGHT, THUMBNAIL_WIDTH } from '@/lib/snapshot';
import type { YourMoment } from '@/lib/types';

interface YourMomentsStripProps {
  moments: YourMoment[];
}

export function YourMomentsStrip({ moments }: YourMomentsStripProps) {
  if (!moments || moments.length === 0) return null;
  const newestFirst = [...moments].sort((a, b) => b.seq - a.seq);

  return (
    <section className="your-moments" aria-labelledby="your-moments-heading">
      <h2 className="section-title" id="your-moments-heading">
        Your moments
      </h2>
      <ul className="ym-grid">
        {newestFirst.map((moment) => (
          <li key={moment.id}>
            <Link className="ym-card" href={`/m/${moment.id}`} aria-label={moment.stamp} prefetch={false}>
              <img
                className="ym-thumb"
                src={moment.thumbnail_url}
                width={THUMBNAIL_WIDTH}
                height={THUMBNAIL_HEIGHT}
                alt=""
                loading="lazy"
                decoding="async"
              />
              <span className="ym-stamp">{moment.stamp}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default YourMomentsStrip;
