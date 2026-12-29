import type { Metadata } from 'next';
import { cache } from 'react';
import { notFound } from 'next/navigation';

import { MomentDetail } from '@/components/MomentDetail';
import { MomentLoadError } from '@/components/MomentLoadError';
import { getGenerator } from '@/engine/registry.js';
import { isValidUuid } from '@/lib/abuse';
import { MOMENT_PUBLIC_COLUMNS, toPublicMoment, type MomentRow } from '@/lib/moment-record';
import { getSupabaseAdmin } from '@/lib/supabase-server';
import type { ExplanationRow, PublicMoment, SoundExplanation } from '@/lib/types';

// One shareable moment, read straight from the frozen record. Dynamic on every request: a hidden
// moment (3 reports) must stop resolving immediately, and nothing here is cacheable.
export const dynamic = 'force-dynamic';

type LoadResult = { kind: 'missing' } | { kind: 'error' } | { kind: 'moment'; moment: PublicMoment };

const loadMoment = cache(async (id: string): Promise<LoadResult> => {
  if (!isValidUuid(id)) return { kind: 'missing' };
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('moments')
      .select(MOMENT_PUBLIC_COLUMNS)
      .eq('id', id)
      .eq('hidden', false)
      .maybeSingle();
    if (error) return { kind: 'error' };
    if (!data) return { kind: 'missing' };
    return { kind: 'moment', moment: toPublicMoment(data as MomentRow) };
  } catch {
    return { kind: 'error' };
  }
});

/**
 * The read-only explanation rows for this record, computed on the server with the generator
 * version the moment was posted with. Doing it here (not in the browser) means the summary is
 * still there when the live replay cannot start. v1.0.0 records have no sound row.
 */
function summaryFor(moment: PublicMoment): { explanations: ExplanationRow[] | null; sound: SoundExplanation | null } {
  try {
    const generator = getGenerator(moment.generator_version);
    const recipe = generator.buildRecipe(moment.raw_inputs) as {
      explanations?: ExplanationRow[];
      soundExplanation?: SoundExplanation;
    };
    return {
      explanations: Array.isArray(recipe.explanations) ? recipe.explanations : null,
      sound: recipe.soundExplanation ?? null,
    };
  } catch {
    return { explanations: null, sound: null };
  }
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const result = await loadMoment(id);
  if (result.kind !== 'moment') return { title: 'Moment' };
  const { moment } = result;
  return {
    title: moment.stamp,
    description: [...moment.raw_inputs.message].slice(0, 140).join(''),
  };
}

export default async function MomentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await loadMoment(id);
  if (result.kind === 'missing') notFound();

  if (result.kind === 'error') {
    return (
      <div className="shell">
        <main>
          <MomentLoadError />
        </main>
      </div>
    );
  }

  const summary = summaryFor(result.moment);
  return (
    <MomentDetail
      moment={result.moment}
      explanations={summary.explanations}
      sound={summary.sound}
    />
  );
}
