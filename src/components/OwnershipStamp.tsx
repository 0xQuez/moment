// Moment — the ownership stamp (design-spec §6).
//
// `Moment #1,284, Dania Beach, 2:36 AM` — server-returned sequence, display city and the
// captured local clock, never viewer time. Rendered as an opaque catalog ticket with a 3 px
// inline-start bar; `first_of_utc_day` swaps to the gold treatment (foreground #F3CD78 on
// #38291C). Text is never burned into the snapshot; callers place the badge row beside it.

import type { RareFlags } from '@/lib/types';

interface OwnershipStampProps {
  /** "Moment #1,284, Dania Beach, 2:36 AM" — formatted by the API (`formatStamp`). */
  stamp: string;
  flags?: RareFlags | null;
}

export function OwnershipStamp({ stamp, flags }: OwnershipStampProps) {
  const gold = flags?.first_of_utc_day === true;
  return (
    <p className="stamp" data-gold={gold ? 'true' : 'false'}>
      {stamp}
    </p>
  );
}

export default OwnershipStamp;
