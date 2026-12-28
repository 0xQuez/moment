-- Moment v1 — initial schema
-- Tables: moments, reports, rate_events, replay_errors
-- RLS: anon reads public (non-hidden) moments only; all writes go through
--      Next.js API routes using the service_role key.
-- Storage: public-read bucket `snapshots`, server-side (service_role) writes only.

-- ---------------------------------------------------------------------------
-- 1. moments
-- ---------------------------------------------------------------------------
create table if not exists public.moments (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique not null,
  seed text not null,
  palette_hash text not null,
  raw_inputs jsonb not null,
  generator_version text not null default 'v1.0.0',
  flags jsonb not null default '{}'::jsonb,
  snapshot_path text not null,
  thumbnail_path text not null,
  city text not null,
  local_time text not null,
  tz text not null,
  visitor_hash text not null,
  created_utc_day date not null default ((now() at time zone 'utc')::date),
  created_at timestamptz not null default now(),
  hidden boolean not null default false
);

create index if not exists idx_moments_created_at
  on public.moments (created_at desc)
  where hidden = false;

create index if not exists idx_moments_visitor_hash
  on public.moments (visitor_hash, created_at desc);

-- Only ONE moment globally per UTC day may hold flags.first_of_utc_day = true.
create unique index if not exists idx_moments_first_of_utc_day
  on public.moments (created_utc_day)
  where ((flags ->> 'first_of_utc_day')::boolean = true);

-- ---------------------------------------------------------------------------
-- 2. reports
-- ---------------------------------------------------------------------------
create table if not exists public.reports (
  id bigint generated always as identity primary key,
  moment_id uuid not null references public.moments (id) on delete cascade,
  ip_hash text not null,
  reason text not null default 'inappropriate',
  created_at timestamptz not null default now(),
  constraint reports_moment_id_ip_hash_key unique (moment_id, ip_hash)
);

-- ---------------------------------------------------------------------------
-- 3. rate_events
-- ---------------------------------------------------------------------------
create table if not exists public.rate_events (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  action text not null check (action in ('post', 'load', 'report')),
  created_at timestamptz not null default now()
);

create index if not exists idx_rate_events_ip_action_created
  on public.rate_events (ip_hash, action, created_at desc);

-- ---------------------------------------------------------------------------
-- 4. replay_errors
-- ---------------------------------------------------------------------------
create table if not exists public.replay_errors (
  id bigint generated always as identity primary key,
  moment_id uuid references public.moments (id) on delete set null,
  generator_version text not null,
  browser text not null,
  error_text text not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 5. Row Level Security
--    anon: SELECT on moments where hidden = false. Nothing else, anywhere.
--    All inserts/updates/deletes happen through the service_role key.
-- ---------------------------------------------------------------------------
alter table public.moments enable row level security;
alter table public.reports enable row level security;
alter table public.rate_events enable row level security;
alter table public.replay_errors enable row level security;

drop policy if exists moments_anon_read on public.moments;
create policy moments_anon_read
  on public.moments
  for select
  to anon
  using (hidden = false);

-- Explicit grants: anon may only read moments; internal tables stay private.
revoke all on public.moments, public.reports, public.rate_events, public.replay_errors from anon;
grant select on public.moments to anon;

grant all on public.moments, public.reports, public.rate_events, public.replay_errors to service_role;

-- ---------------------------------------------------------------------------
-- 6. Storage bucket: snapshots (public read, server-side write only)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('snapshots', 'snapshots', true)
on conflict (id) do nothing;

drop policy if exists snapshots_public_read on storage.objects;
create policy snapshots_public_read
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'snapshots');
