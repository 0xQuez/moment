-- Moment — atomic rate limiting and report + auto-hide (M5c moderation hardening)
--
-- Two single-statement server functions so the API routes stop doing read-then-write
-- sequences that can overshoot a quota or hide a moment without the matching report:
--
--   * check_rate_limit(ip_hash, action, max, window_seconds) — counts the rolling window and
--     records the event in one transaction, serialized per (ip_hash, action) with a transaction
--     advisory lock. Concurrent requests for the same bucket can no longer slip past the cap.
--   * report_moment(moment_id, ip_hash, reason, hide_threshold) — inserts the report (a repeat
--     from the same ip_hash is a no-op), counts the moment's reports and flips `hidden` at the
--     threshold, all in one transaction. The caller either gets the committed truth or an error;
--     there is no "reported but not hidden" half-state to paper over.
--
-- Both functions are service_role-only: they are called from Next.js API routes with the
-- service_role key, never from the browser. Additive migration: no table, column, index or row
-- is changed, and existing rows are untouched.

-- ---------------------------------------------------------------------------
-- 1. Rate limit: count + record, one transaction
-- ---------------------------------------------------------------------------

create or replace function public.check_rate_limit(
  p_ip_hash text,
  p_action text,
  p_max integer,
  p_window_seconds integer
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_window_start timestamptz;
  v_count integer;
  v_oldest timestamptz;
  v_retry_after integer;
  v_event_id bigint;
begin
  if p_ip_hash is null or p_action is null or p_max is null or p_window_seconds is null then
    raise exception 'check_rate_limit: null argument' using errcode = '22023';
  end if;

  -- Serialize the whole check-then-record for this bucket. Transactions that were already in
  -- flight finish first, so the count below sees every event that committed before us.
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash || ':' || p_action, 0));

  v_window_start := v_now - make_interval(secs => p_window_seconds);

  select count(*), min(created_at)
    into v_count, v_oldest
    from public.rate_events
   where ip_hash = p_ip_hash
     and action = p_action
     and created_at >= v_window_start;

  if v_count >= p_max then
    v_retry_after := greatest(
      1,
      ceil(extract(epoch from (v_oldest + make_interval(secs => p_window_seconds) - v_now)))
    );
    return jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'retry_after_seconds', v_retry_after,
      'limit', p_max,
      'window_seconds', p_window_seconds
    );
  end if;

  insert into public.rate_events (ip_hash, action)
  values (p_ip_hash, p_action)
  returning id into v_event_id;

  return jsonb_build_object(
    'allowed', true,
    'remaining', greatest(0, p_max - v_count - 1),
    'event_id', v_event_id,
    'limit', p_max,
    'window_seconds', p_window_seconds
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Report + auto-hide: one transaction per moment
-- ---------------------------------------------------------------------------

create or replace function public.report_moment(
  p_moment_id uuid,
  p_ip_hash text,
  p_reason text,
  p_hide_threshold integer
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hidden_before boolean;
  v_hidden boolean;
  v_inserted_id bigint;
  v_already_reported boolean := false;
  v_count integer;
begin
  if p_moment_id is null or p_ip_hash is null or p_hide_threshold is null then
    raise exception 'report_moment: null argument' using errcode = '22023';
  end if;

  -- One report transaction at a time per moment: the count below is exact and two concurrent
  -- third reports cannot both decide "not hidden yet" or race the update.
  perform pg_advisory_xact_lock(hashtextextended('report:' || p_moment_id::text, 0));

  select hidden into v_hidden_before from public.moments where id = p_moment_id for update;
  if not found then
    return jsonb_build_object('found', false);
  end if;

  insert into public.reports (moment_id, ip_hash, reason)
  values (p_moment_id, p_ip_hash, coalesce(nullif(p_reason, ''), 'inappropriate'))
  on conflict (moment_id, ip_hash) do nothing
  returning id into v_inserted_id;

  v_already_reported := v_inserted_id is null;

  select count(*) into v_count from public.reports where moment_id = p_moment_id;

  v_hidden := coalesce(v_hidden_before, false);
  if v_count >= p_hide_threshold and not v_hidden then
    update public.moments set hidden = true where id = p_moment_id;
    v_hidden := true;
  end if;

  return jsonb_build_object(
    'found', true,
    'reported', true,
    'already_reported', v_already_reported,
    'hidden', v_hidden
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Grants: service_role only (the API routes), never anon/authenticated
-- ---------------------------------------------------------------------------

revoke all on function public.check_rate_limit(text, text, integer, integer) from public;
revoke all on function public.report_moment(uuid, text, text, integer) from public;
revoke execute on function public.check_rate_limit(text, text, integer, integer) from anon, authenticated;
revoke execute on function public.report_moment(uuid, text, text, integer) from anon, authenticated;

grant execute on function public.check_rate_limit(text, text, integer, integer) to service_role;
grant execute on function public.report_moment(uuid, text, text, integer) to service_role;
