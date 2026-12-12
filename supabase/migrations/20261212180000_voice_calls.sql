-- Realtime voice calls the API opened (issue #86). The hourly caps on calls per
-- interview and per student (#82) are counted here, not in each API process, so
-- they hold across workers and replicas and survive restarts.

create table public.voice_calls (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.interview_sessions (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  started_at timestamptz not null default clock_timestamp()
);

create index voice_calls_user_started_idx on public.voice_calls (user_id, started_at);
create index voice_calls_session_started_idx on public.voice_calls (session_id, started_at);
create index voice_calls_started_idx on public.voice_calls (started_at);

-- Only the backend's privileged connection uses it: RLS on, no policies, no grants.
alter table public.voice_calls enable row level security;
revoke all on public.voice_calls from anon, authenticated;

-- Records a call if the interview and the student are both under their caps for
-- the last window_seconds. Returns the new call's id, or a null id and the
-- seconds until a slot frees up. One advisory lock per student serialises
-- concurrent reservations from every API process (an interview belongs to one
-- student, so it covers the interview's cap too).
create function public.reserve_voice_call(
  p_session_id uuid,
  p_user_id uuid,
  p_per_session integer,
  p_per_user integer,
  p_window_seconds integer
)
returns table (call_id bigint, retry_after integer)
language plpgsql
set search_path = ''
as $$
declare
  at_time timestamptz;
  since timestamptz;
  window_length interval := make_interval(secs => p_window_seconds);
  session_count integer;
  user_count integer;
  frees_at timestamptz := '-infinity';
  oldest timestamptz;
  new_id bigint;
begin
  if p_per_session < 1 or p_per_user < 1 or p_window_seconds < 1 then
    raise exception 'caps and window must be positive' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('voice_calls:' || p_user_id::text, 0));
  at_time := clock_timestamp();
  since := at_time - window_length;

  -- Expired calls never count again.
  delete from public.voice_calls where started_at <= since;

  select count(*) into user_count
    from public.voice_calls where user_id = p_user_id;
  select count(*) into session_count
    from public.voice_calls where session_id = p_session_id;

  -- A slot frees up when enough of the oldest calls leave the window.
  if session_count >= p_per_session then
    select started_at into oldest from public.voice_calls
      where session_id = p_session_id
      order by started_at offset session_count - p_per_session limit 1;
    frees_at := greatest(frees_at, oldest + window_length);
  end if;
  if user_count >= p_per_user then
    select started_at into oldest from public.voice_calls
      where user_id = p_user_id
      order by started_at offset user_count - p_per_user limit 1;
    frees_at := greatest(frees_at, oldest + window_length);
  end if;

  if frees_at > '-infinity' then
    return query select null::bigint,
      greatest(1, ceil(extract(epoch from frees_at - at_time)))::integer;
    return;
  end if;

  insert into public.voice_calls (session_id, user_id, started_at)
    values (p_session_id, p_user_id, at_time)
    returning id into new_id;
  return query select new_id, null::integer;
end;
$$;

revoke execute on function public.reserve_voice_call(uuid, uuid, integer, integer, integer)
  from public, anon, authenticated;
