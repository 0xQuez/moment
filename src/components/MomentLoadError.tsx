'use client';

// Moment — `/m/[id]` transient load failure (design-spec §6: `This moment couldn't load.` + `Retry`).
// A hidden or missing moment is a 404 instead (`notFound()`); this only shows when the record
// store itself could not be read. Retry re-runs the server component without changing the URL.

import { useRouter } from 'next/navigation';

export function MomentLoadError() {
  const router = useRouter();
  return (
    <div className="page-head" role="alert">
      <h1 className="page-title">This moment couldn’t load.</h1>
      <button type="button" className="text-button" onClick={() => router.refresh()}>
        Retry
      </button>
    </div>
  );
}

export default MomentLoadError;
