-- Realtime voice calls the API opened (issue #86). The hourly caps on calls per
-- interview and per student (#82) are counted here, not in each API process, so
-- they hold across workers and replicas and survive restarts.

-- So a call can name its interview and the interview's owner together (below).
alter table public.interview_sessions
  add constraint interview_sessions_id_user_key unique (id, user_id);

create table public.voice_calls (
  id bigint generated always as identity primary key,
  session_id uuid not null,
  user_id uuid not null,
  started_at timestamptz not null default clock_timestamp(),
  -- A call is charged to the student who owns the interview, never another.
  -- This is the call's only foreign key: deleting a student deletes their
  -- interviews, and that deletes their calls. With a second key straight to
  -- auth.users, recording a call would also wait on the student's row, which
  -- a deletion of the student holds while it waits on the interview the
  -- reservation holds: a deadlock.
  foreign key (session_id, user_id)
    references public.interview_sessions (id, user_id) on delete cascade
);

create index voice_calls_user_started_idx on public.voice_calls (user_id, started_at);
create index voice_calls_session_user_idx on public.voice_calls (session_id, user_id);
create index voice_calls_started_idx on public.voice_calls (started_at);

-- Only the backend's privileged connection uses it: RLS on, no policies, no grants.
alter table public.voice_calls enable row level security;
revoke all on public.voice_calls from anon, authenticated;

-- Records a call if the interview and the student are both under their caps for
-- the last hour. Returns the new call's id, or a null id and the seconds until a
-- slot frees up. The interview must belong to the student (22023 otherwise)
-- and still be in progress (55000 otherwise).
--
-- One advisory lock per student serialises reservations from every API process;
-- an interview belongs to one student, so it covers the interview's cap too.
-- The lock only helps if each statement after it sees what earlier holders
-- committed, which is READ COMMITTED (Postgres' default, and the API's): under
-- REPEATABLE READ or SERIALIZABLE the transaction's snapshot predates the lock,
-- so the function refuses to run (0A000). Both counts and both frees-up times
-- come from one statement (one snapshot), so a call released meanwhile can't be
-- half counted.
create function public.reserve_voice_call(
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
    raise exception 'reserve_voice_call needs READ COMMITTED, not %',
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
  -- With n calls in the hour and a cap of c, a slot frees up when the c-th most
  -- recent call leaves the hour.
  with clock as materialized (
    select clock_timestamp() as at
  ), recent as (
    select v.session_id, v.started_at
    from public.voice_calls v
    where v.user_id = p_user_id
      and v.started_at > (select c.at from clock c) - interval '1 hour'
  )
  select
    (select c.at from clock c),
    count(*) filter (where r.session_id = p_session_id),
    count(*),
    (select x.started_at from recent x where x.session_id = p_session_id
      order by x.started_at desc offset p_per_session - 1 limit 1),
    (select x.started_at from recent x
      order by x.started_at desc offset p_per_user - 1 limit 1)
  into at_time, session_count, user_count, session_frees_at, user_frees_at
  from recent r;

  if session_count >= p_per_session or user_count >= p_per_user then
    frees_at := greatest(
      case when session_count >= p_per_session then session_frees_at end,
      case when user_count >= p_per_user then user_frees_at end
    ) + interval '1 hour';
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

revoke execute on function public.reserve_voice_call(uuid, uuid, integer, integer)
  from public, anon, authenticated;

-- Deletes up to p_batch calls that left the hour (any student's), skipping rows
-- another transaction holds, and returns how many it deleted. For a scheduled
-- job, or the API, to keep the table at about an hour of calls.
-- Runs one at a time: a run first waits on the pruner's advisory lock (the
-- two-key form, apart from the students' one-key locks), so runs never compete
-- for the same rows, and a session holding that lock keeps the job off the table
-- until it lets go or disconnects (the concurrency tests rely on this).
create function public.prune_voice_calls(p_batch integer default 1000)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  pruned integer;
begin
  perform pg_advisory_xact_lock(hashtext('public.prune_voice_calls'), 0);
  -- statement_timestamp() is fixed for the run, so the cutoff bounds an index
  -- scan of voice_calls_started_idx instead of being recomputed per row. After
  -- a wait on the lock it is the earlier time, so the run deletes no more.
  with expired as (
    select v.id from public.voice_calls v
    where v.started_at <= statement_timestamp() - interval '1 hour'
    order by v.started_at
    limit greatest(coalesce(p_batch, 0), 0)
    for update skip locked
  ), deleted as (
    delete from public.voice_calls v using expired e where v.id = e.id returning 1
  )
  select count(*)::integer into pruned from deleted;
  return pruned;
end;
$$;

revoke execute on function public.prune_voice_calls(integer)
  from public, anon, authenticated;

-- Prune every minute, outside any student's reservation. A run deletes at most
-- 5000 calls, so short that it barely holds a lock, and the job drains up to
-- 300,000 calls an hour. Below that many calls an hour, the table holds about an
-- hour and a minute of calls; above it, the backlog grows by the difference, and
-- the batch or the schedule needs raising.
create extension if not exists pg_cron;
select cron.schedule(
  'prune-voice-calls',
  '* * * * *',
  $$select public.prune_voice_calls(5000)$$
);
