// Moment — server-only Supabase admin client (service_role).
//
// Server-only: reads SUPABASE_SERVICE_ROLE_KEY from the environment, which must never be exposed
// to the browser (no NEXT_PUBLIC_ prefix). Never import this from a client component; the runtime
// guard below throws loudly if it ever is.
//
// RLS stays on for every table. `anon` can only select non-hidden moments; all writes happen in
// the API routes through this client.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SNAPSHOTS_BUCKET = 'snapshots';

let adminClient: SupabaseClient | null = null;

export function getSupabaseAdmin(): SupabaseClient {
  if (typeof window !== 'undefined') {
    throw new Error('src/lib/supabase-server.ts is server-only and cannot run in the browser');
  }
  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (server-side env only)');
  }
  if (!adminClient) {
    adminClient = createClient(url, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { headers: { 'x-moment-server': '1' } },
    });
  }
  return adminClient;
}
