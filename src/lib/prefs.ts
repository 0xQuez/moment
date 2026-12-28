// Moment — the one remembered preference (design-spec §5, Mute): `moment_muted` in localStorage,
// values "true" / "false", default false, silently in-memory when storage is unavailable.

export const MUTED_STORAGE_KEY = 'moment_muted';

export function readMutedPreference(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(MUTED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeMutedPreference(muted: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(MUTED_STORAGE_KEY, muted ? 'true' : 'false');
  } catch {
    // Private mode or blocked storage: the in-memory state still applies for this visit.
  }
}
