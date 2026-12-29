// GET /api/moments/[id]
//
// One posted moment by id: the frozen record plus public Storage URLs and the formatted stamp.
// Hidden and missing moments both answer 404 (a hidden moment is gone as far as the public is
// concerned), and a malformed id is a 404 too so the URL space stays clean.

import { NextResponse, type NextRequest } from 'next/server';

import { isValidUuid } from '@/lib/abuse';
import { jsonError, NO_STORE } from '@/lib/http';
import { MOMENT_PUBLIC_COLUMNS, toPublicMoment, type MomentRow } from '@/lib/moment-record';
import { getSupabaseAdmin } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return jsonError(404, 'NOT_FOUND', 'Moment not found.');
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('moments')
    .select(MOMENT_PUBLIC_COLUMNS)
    .eq('id', id)
    .eq('hidden', false)
    .maybeSingle();

  if (error) return jsonError(500, 'QUERY_FAILED', 'Could not load that moment.');
  if (!data) return jsonError(404, 'NOT_FOUND', 'Moment not found.');

  return NextResponse.json({ moment: toPublicMoment(data as MomentRow) }, { headers: { ...NO_STORE } });
}
