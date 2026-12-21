-- Every voice-call request forwarded to OpenAI counts towards a per-student
-- hourly cap of its own, refused or not (issues #91 and #148).
begin;
select plan(22);

select has_table('public', 'voice_call_attempts', 'attempts have a table');
select ok(
  (select relrowsecurity from pg_class where oid = 'public.voice_call_attempts'::regclass),
  'with row level security on'
);
select is(
  (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'voice_call_attempts'),
  0, 'and no policies'
);
select ok(
  not has_table_privilege('authenticated', 'public.voice_call_attempts', 'select, insert, update, delete'),
  'authenticated cannot touch attempts'
);
select ok(
  not has_table_privilege('anon', 'public.voice_call_attempts', 'select, insert, update, delete'),
  'anon cannot touch attempts'
);
select ok(
  not has_function_privilege('authenticated', 'public.record_voice_call_attempt(uuid, integer)', 'execute'),
  'authenticated cannot record attempts'
);
select ok(
  not has_function_privilege('anon', 'public.record_voice_call_attempt(uuid, integer)', 'execute'),
  'anon cannot record attempts'
);

insert into auth.users (id, email) values
  ('abababab-0000-0000-0000-000000000001', 'ann@mail.utoronto.ca'),
  ('abababab-0000-0000-0000-000000000002', 'ben@mail.utoronto.ca');

select is(public.record_voice_call_attempt('abababab-0000-0000-0000-000000000001', 2), null, 'a first attempt is recorded');
select is(public.record_voice_call_attempt('abababab-0000-0000-0000-000000000001', 2), null, 'so is a second, up to the cap');
select is(
  (select count(*)::int from public.voice_call_attempts where user_id = 'abababab-0000-0000-0000-000000000001'),
  2, 'each recorded once'
);
select ok(
  public.record_voice_call_attempt('abababab-0000-0000-0000-000000000001', 2) between 3590 and 3600,
  'at the cap, the retry waits for the oldest attempt to leave the hour'
);
select is(
  (select count(*)::int from public.voice_call_attempts where user_id = 'abababab-0000-0000-0000-000000000001'),
  2, 'and a refused attempt is not recorded'
);
select is(public.record_voice_call_attempt('abababab-0000-0000-0000-000000000002', 2), null, 'another student has a cap of their own');

-- An attempt that left the hour stops counting; the scheduled job deletes it.
update public.voice_call_attempts set attempted_at = clock_timestamp() - interval '61 minutes'
  where id = (select min(id) from public.voice_call_attempts where user_id = 'abababab-0000-0000-0000-000000000001');
select is(public.record_voice_call_attempt('abababab-0000-0000-0000-000000000001', 2), null, 'an attempt from over an hour ago no longer counts');
select is(
  (select count(*)::int from public.voice_call_attempts
   where user_id = 'abababab-0000-0000-0000-000000000001' and attempted_at <= clock_timestamp() - interval '1 hour'),
  1, 'and is left for the scheduled job (no row locks a deletion of the student could wait on)'
);

-- At the cap, an attempt about to leave the hour still waits at least a second. The function reads
-- clock_timestamp() itself, so the clock can't be pinned here: the row is left half a second, far
-- more than the gap between this statement and the next.
update public.voice_call_attempts set attempted_at = clock_timestamp() - interval '3599.5 seconds'
  where id = (select min(id) from public.voice_call_attempts
    where user_id = 'abababab-0000-0000-0000-000000000001' and attempted_at > clock_timestamp() - interval '1 hour');
select is(
  public.record_voice_call_attempt('abababab-0000-0000-0000-000000000001', 2), 1,
  'the retry is never under a second'
);

select throws_ok(
  $$select public.record_voice_call_attempt('abababab-0000-0000-0000-000000000001', 0)$$,
  '22023', null, 'a cap below 1 is refused'
);
select throws_ok(
  $$select public.record_voice_call_attempt(null, 2)$$,
  '22023', null, 'a missing student is refused'
);

select is(
  (select active from cron.job where jobname = 'prune-voice-call-attempts'),
  true, 'a scheduled job is active'
);
-- Run the job's own command: it deletes the attempts that left the hour, and only those.
do $$ begin execute (select command from cron.job where jobname = 'prune-voice-call-attempts'); end $$;
select is(
  (select count(*)::int from public.voice_call_attempts where attempted_at <= now() - interval '1 hour'),
  0, 'the job deletes everyone''s attempts that left the hour'
);
select is(
  (select count(*)::int from public.voice_call_attempts),
  3, 'and keeps the ones still in the hour'
);

delete from auth.users where id = 'abababab-0000-0000-0000-000000000001';
select is(
  (select count(*)::int from public.voice_call_attempts where user_id = 'abababab-0000-0000-0000-000000000001'),
  0, 'deleting a student deletes their attempts'
);

select * from finish();
rollback;
