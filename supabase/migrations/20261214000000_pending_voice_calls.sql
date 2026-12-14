-- Pending voice-call reservations (issue #112). A pending reservation
-- (`reserve_pending_voice_call`) counts towards the hourly caps from the start,
-- but only for a short pending window unless the API holds it
-- (`hold_voice_call`) once OpenAI may have opened the call.
-- A call OpenAI surely refused is released (deleted) by the API; if the
-- database is unreachable for that, the reservation stops counting by itself
-- when its window lapses, across API restarts, with nothing left to retry.
-- The window is far longer than the API takes to open a call (its requests
-- give up within seconds), so a call that may have started is held well
-- before its reservation could lapse.

-- null: held, so it counts for its whole hour (and every call recorded before
-- this migration is). Otherwise the reservation stops counting at this time.
alter table public.voice_calls add column pending_until timestamptz;

-- Records a call if the interview and the student are both under their caps,
-- as reserve_voice_call does, but as a pending reservation (2 minutes). A
-- lapsed reservation no longer counts, and the retry time is when a slot frees
-- up: a call leaving the hour, or a pending one lapsing, whichever comes first
-- for each call.
create function public.reserve_pending_voice_call(
  p_session_id uuid,
  p_user_id uuid,
  p_per_session integer,
  p_per_user integer
)
returns table (call_id bigint, retry_after integer)
language plpgsql
set search_path = ''
as $$
declare
  at_time timestamptz;
  session_count integer;
  user_count integer;
  session_frees_at timestamptz;
  user_frees_at timestamptz;
  frees_at timestamptz;
  new_id bigint;
  interview_status text;
begin
  if coalesce(p_per_session, 0) < 1 or coalesce(p_per_user, 0) < 1 then
    raise exception 'caps must be positive integers' using errcode = '22023';
  end if;
  if p_session_id is null or p_user_id is null then
    raise exception 'interview and user are required' using errcode = '22023';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'reserving a voice call needs READ COMMITTED, not %',
      current_setting('transaction_isolation')
      using errcode = '0A000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('voice_calls:' || p_user_id::text, 0));

  -- Checked after the lock, and the row held (FOR SHARE) until commit, so the
  -- interview can't be deleted, change hands or finish before the call is
  -- recorded: whatever ends it waits for this reservation, or this reservation
  -- waits for it and sees the result. Nothing that changes an interview touches
  -- voice_calls or this lock, so holding the row here can't deadlock with it.
  select s.status::text into interview_status from public.interview_sessions s
    where s.id = p_session_id and s.user_id = p_user_id
    for share;
  if not found then
    raise exception 'interview % does not belong to user %', p_session_id, p_user_id
      using errcode = '22023';
  end if;
  if interview_status <> 'active' then
    raise exception 'interview % is %, not active', p_session_id, interview_status
      using errcode = '55000';
  end if;

  -- This student's calls that left the hour never count again. Only their own
  -- rows, under their own lock, so students never wait on each other here;
  -- prune_voice_calls() clears everyone else's. Cleanup only: the count below
  -- takes its own time. It never waits for a row lock: holding the interview
  -- FOR SHARE while waiting on a call another transaction holds (say, deleting
  -- the student's other interview) could deadlock with that transaction
  -- finishing this interview. A locked row is left to the pruner.
  delete from public.voice_calls v
    where v.id in (
      select e.id from public.voice_calls e
      where e.user_id = p_user_id and e.started_at <= clock_timestamp() - interval '1 hour'
      for update skip locked
    );

  -- The call's time is read once, inside the counting statement, so after its
  -- snapshot: any call the snapshot no longer sees (pruned by another
  -- transaction) had already left the hour by then. The same time bounds the
  -- window, dates the call and gives the retry time.
  -- With n calls counting and a cap of c, a slot frees up when the c-th call
  -- from the last to stop counting stops (n - c + 1 of them have stopped then).
  with clock as materialized (
    select clock_timestamp() as at
  ), recent as (
    -- When each call stops counting: when it leaves the hour, or sooner when
    -- its reservation lapses unheld.
    select v.session_id,
      least(v.started_at + interval '1 hour', coalesce(v.pending_until, 'infinity')) as frees
    from public.voice_calls v
    where v.user_id = p_user_id
      and v.started_at > (select c.at from clock c) - interval '1 hour'
      and (v.pending_until is null or v.pending_until > (select c.at from clock c))
  )
  select
    (select c.at from clock c),
    count(*) filter (where r.session_id = p_session_id),
    count(*),
    (select x.frees from recent x where x.session_id = p_session_id
      order by x.frees desc offset p_per_session - 1 limit 1),
    (select x.frees from recent x
      order by x.frees desc offset p_per_user - 1 limit 1)
  into at_time, session_count, user_count, session_frees_at, user_frees_at
  from recent r;

  if session_count >= p_per_session or user_count >= p_per_user then
    frees_at := greatest(
      case when session_count >= p_per_session then session_frees_at end,
      case when user_count >= p_per_user then user_frees_at end
    );
    return query select null::bigint,
      greatest(1, ceil(extract(epoch from frees_at - at_time)))::integer;
    return;
  end if;

  insert into public.voice_calls (session_id, user_id, started_at, pending_until)
    values (p_session_id, p_user_id, at_time, at_time + interval '2 minutes')
    returning id into new_id;
  return query select new_id, null::integer;
end;
$$;

-- Holds a reservation still pending: it counts for its whole hour from now
-- on. Returns whether it is held: false if it was never recorded, was released
-- or pruned, or lapsed (it stopped counting, so its slot may have gone to
-- another call: holding it now could put the student over a cap, so the API
-- treats it as a call it couldn't admit). Under the student's lock, like
-- the reservations, so a hold and a reservation never interleave.
-- Idempotent: holding a held call says true again.
create function public.hold_voice_call(p_call_id bigint)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  owner uuid;
  held integer;
begin
  select v.user_id into owner from public.voice_calls v where v.id = p_call_id;
  if not found then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('voice_calls:' || owner::text, 0));
  -- Read again after the lock: a reservation committed meanwhile is seen, and
  -- a lapse is judged against now.
  update public.voice_calls v set pending_until = null
    where v.id = p_call_id
      and (v.pending_until is null or v.pending_until > clock_timestamp());
  get diagnostics held = row_count;
  return held = 1;
end;
$$;

revoke execute on function public.reserve_pending_voice_call(uuid, uuid, integer, integer)
  from public, anon, authenticated;

-- The existing RPC keeps its meaning: a call it records is held from the start
-- and counts for its whole hour. An API that never holds its calls (one
-- deployed before #84) stays within the caps when this migration runs first.
-- It now also sees pending reservations lapse. Same signature and grants.
create or replace function public.reserve_voice_call(
  p_session_id uuid,
  p_user_id uuid,
  p_per_session integer,
  p_per_user integer
)
returns table (call_id bigint, retry_after integer)
language plpgsql
set search_path = ''
as $$
declare
  reserved record;
begin
  select r.call_id, r.retry_after into reserved
    from public.reserve_pending_voice_call(p_session_id, p_user_id, p_per_session, p_per_user) r;
  -- Still under the student's lock (it lasts until the transaction ends).
  if reserved.call_id is not null then
    update public.voice_calls v set pending_until = null where v.id = reserved.call_id;
  end if;
  return query select reserved.call_id, reserved.retry_after;
end;
$$;

revoke execute on function public.hold_voice_call(bigint) from public, anon, authenticated;
