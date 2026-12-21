-- Every voice-call request the API forwards to OpenAI, per student, so repeated
-- refusals can be capped (issues #91 and #148). voice_calls caps calls that may
-- have started; a refused one gives its slot back, so it can't cap requests
-- OpenAI keeps refusing. This counts them all, refused or not.
-- Only the backend's privileged connection uses it: RLS on, no policies, no grants.
create table public.voice_call_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  attempted_at timestamptz not null default clock_timestamp()
);

create index voice_call_attempts_user_idx
  on public.voice_call_attempts (user_id, attempted_at);
create index voice_call_attempts_attempted_idx
  on public.voice_call_attempts (attempted_at);

alter table public.voice_call_attempts enable row level security;
revoke all on public.voice_call_attempts from anon, authenticated;

-- Whole seconds until an attempt made at p_frees_at leaves the hour, as seen at
-- p_at: at least 1, so a refusal never says to retry at once.
create function public.voice_call_retry_seconds(p_frees_at timestamptz, p_at timestamptz)
returns integer
language sql
immutable
set search_path = ''
as $$
  select greatest(1, ceil(extract(epoch from p_frees_at + interval '1 hour' - p_at)))::integer
$$;

revoke execute on function public.voice_call_retry_seconds(timestamptz, timestamptz)
  from public, anon, authenticated;

-- Records an attempt for the student and returns null if they have fewer than
-- p_per_hour attempts in the last hour; otherwise records nothing and returns
-- the seconds until one leaves the hour (at least 1). Runs one at a time per
-- student (its own advisory lock, apart from the voice_calls one), so two
-- requests can't both take the last attempt.
create function public.record_voice_call_attempt(p_user_id uuid, p_per_hour integer)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  at_time timestamptz;
  attempts integer;
  frees_at timestamptz;
begin
  if coalesce(p_per_hour, 0) < 1 then
    raise exception 'the cap must be a positive integer' using errcode = '22023';
  end if;
  if p_user_id is null then
    raise exception 'a user is required' using errcode = '22023';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'recording a voice-call attempt needs READ COMMITTED, not %',
      current_setting('transaction_isolation')
      using errcode = '0A000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('voice_call_attempts:' || p_user_id::text, 0));

  -- Attempts that left the hour are left for the scheduled job: deleting this
  -- student's rows here would lock them, and a deletion of the student waiting
  -- on those rows while this insert waits on the student would deadlock.
  -- The time is read once, inside the counting statement, so after its
  -- snapshot (taken after the lock, so it sees every attempt committed before):
  -- a row the job pruned meanwhile had already left the hour by then.
  -- With n attempts in the hour and a cap of c, one is free when the c-th
  -- newest leaves the hour.
  with clock as materialized (
    select clock_timestamp() as at
  ), recent as (
    select a.attempted_at
    from public.voice_call_attempts a
    where a.user_id = p_user_id
      and a.attempted_at > (select c.at from clock c) - interval '1 hour'
  )
  select
    (select c.at from clock c),
    (select count(*)::integer from recent),
    (select r.attempted_at from recent r order by r.attempted_at desc offset p_per_hour - 1 limit 1)
  into at_time, attempts, frees_at;

  if attempts >= p_per_hour then
    return public.voice_call_retry_seconds(frees_at, at_time);
  end if;

  insert into public.voice_call_attempts (user_id, attempted_at) values (p_user_id, at_time);
  return null;
end;
$$;

revoke execute on function public.record_voice_call_attempt(uuid, integer)
  from public, anon, authenticated;

-- Everyone else's attempts that left the hour, every five minutes.
select cron.schedule(
  'prune-voice-call-attempts',
  '*/5 * * * *',
  $$delete from public.voice_call_attempts where attempted_at <= now() - interval '1 hour'$$
);
