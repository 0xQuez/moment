'use client';

// Moment — the remembered mute preference as a hook (design-spec §5, Mute).
//
// `moment_muted` in localStorage, values "true" / "false", default false, in-memory when storage
// is blocked. `/` keeps its own copy of this state machine (it also drives the score controller);
// `/board` and `/m/[id]` share this hook so both read and write the same key.
//
// The toggle takes the click event: unmuting is what starts a replay's score when the replay was
// primed while muted, so a script-dispatched click must not flip it (src/lib/trusted-input.ts).

import { useCallback, useEffect, useState } from 'react';
import type { MouseEvent } from 'react';

import { readMutedPreference, writeMutedPreference } from '@/lib/prefs';
import { isTrustedInput } from '@/lib/trusted-input';

export function useMutedPreference(): [boolean, (event: MouseEvent<HTMLButtonElement>) => void] {
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    setMuted(readMutedPreference());
  }, []);

  const toggle = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    // Only a real click toggles: an untrusted event is not a gesture and must not reach the score.
    if (!isTrustedInput(event)) return;
    setMuted((current) => {
      const next = !current;
      writeMutedPreference(next);
      return next;
    });
  }, []);

  return [muted, toggle];
}

export default useMutedPreference;
