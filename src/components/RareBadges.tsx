// Moment — the rare-trait badges (design-spec §3, §5, §6).
//
// Text labels with the token colour pair for each trait — never colour alone. Order is fixed:
// first of UTC day, full moon, local midnight, thunderstorm. The badge set is chosen by the
// caller: on the draft only the traits the inputs actually carry; after posting the server's
// flags (including the server-assigned `first_of_utc_day`) are shown next to the stamp.

import type { RareFlags } from '@/lib/types';

export const RARE_BADGE_ORDER: ReadonlyArray<{ key: keyof RareFlags; label: string; className: string }> = [
  { key: 'first_of_utc_day', label: 'First of the UTC day', className: 'badge--first-of-day' },
  { key: 'full_moon', label: 'Full moon', className: 'badge--full-moon' },
  { key: 'local_midnight', label: 'Local midnight', className: 'badge--local-midnight' },
  { key: 'thunderstorm', label: 'Thunderstorm', className: 'badge--thunderstorm' },
];

interface RareBadgesProps {
  flags?: RareFlags | null;
  /** The draft can never claim `first_of_utc_day` — only the server confirms it at post time. */
  includeFirstOfDay?: boolean;
}

export function RareBadges({ flags, includeFirstOfDay = true }: RareBadgesProps) {
  if (!flags) return null;
  const active = RARE_BADGE_ORDER.filter(
    ({ key }) => flags[key] === true && (includeFirstOfDay || key !== 'first_of_utc_day'),
  );
  if (active.length === 0) return null;

  return (
    <ul className="badges" aria-label="Rare traits">
      {active.map(({ key, label, className }) => (
        <li key={key} className={`badge ${className}`} data-rare={key}>
          {label}
        </li>
      ))}
    </ul>
  );
}

export default RareBadges;
