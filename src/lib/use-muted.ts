'use client';

// Moment — the remembered mute preference as a hook (design-spec §5, Mute).
//
// `moment_muted` in localStorage, values "true" / "false", default false, in-memory when storage
// is blocked. `/` keeps its own copy of this state machine (it also drives the score controller);
// `/board` and `/m/[id]` share this hook so both read and write the same key.

import { useCallback, useEffect, useState } from 'react';

import { readMutedPreference, writeMutedPreference } from '@/lib/prefs';

export function useMutedPreference(): [boolean, () => void] {
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    setMuted(readMutedPreference());
  }, []);

  const toggle = useCallback(() => {
    setMuted((current) => {
      const next = !current;
      writeMutedPreference(next);
      return next;
    });
  }, []);

  return [muted, toggle];
}

export default useMutedPreference;
