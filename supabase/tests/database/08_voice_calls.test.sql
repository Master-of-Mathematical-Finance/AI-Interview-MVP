begin;
select plan(19);

select has_table('public', 'voice_calls', 'voice_calls exists');
select ok(
  (select relrowsecurity from pg_class where oid = 'public.voice_calls'::regclass),
  'voice_calls has RLS on'
);
select table_privs_are('public', 'voice_calls', 'authenticated', array[]::text[], 'authenticated has no access to voice_calls');
select table_privs_are('public', 'voice_calls', 'anon', array[]::text[], 'anon has no access to voice_calls');
select ok(
  not has_function_privilege('authenticated', 'public.reserve_voice_call(uuid, uuid, integer, integer, integer)', 'execute'),
  'authenticated cannot reserve calls'
);
select ok(
  not has_function_privilege('anon', 'public.reserve_voice_call(uuid, uuid, integer, integer, integer)', 'execute'),
  'anon cannot reserve calls'
);

insert into auth.users (id, email) values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'dana@mail.utoronto.ca'),
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'eve@mail.utoronto.ca');
insert into public.interview_sessions (id, user_id, track_id) values
  ('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', (select id from public.tracks where slug = 'mixed')),
  ('d0000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', (select id from public.tracks where slug = 'mixed')),
  ('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', (select id from public.tracks where slug = 'mixed'));

-- Two calls per interview, three per student, per hour.
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3, 3600)),
  null, 'first call in the interview is recorded'
);
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3, 3600)),
  null, 'second call in the interview is recorded'
);
select is(
  (select row(call_id is null, retry_after between 3590 and 3600)::text
   from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3, 3600)),
  '(t,t)', 'a third call in the interview is refused until the oldest leaves the hour'
);
select is(
  (select count(*)::int from public.voice_calls where session_id = 'd0000000-0000-0000-0000-000000000001'),
  2, 'a refused call is not recorded'
);
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3, 3600)),
  null, 'the student can still call from another interview'
);
select is(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3, 3600)),
  null, 'the student cap counts calls across interviews'
);
select isnt(
  (select call_id from public.reserve_voice_call('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 2, 3, 3600)),
  null, 'another student has their own cap'
);

-- Calls that left the window stop counting and are removed.
update public.voice_calls set started_at = clock_timestamp() - interval '2 hours'
  where session_id = 'd0000000-0000-0000-0000-000000000001';
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3, 3600)),
  null, 'calls older than the window do not count'
);
select is(
  (select count(*)::int from public.voice_calls where started_at < clock_timestamp() - interval '1 hour'),
  0, 'expired calls are deleted'
);

-- When both caps are hit, the later of the two frees-up times wins.
update public.voice_calls set started_at = clock_timestamp() - interval '50 minutes'
  where session_id = 'd0000000-0000-0000-0000-000000000002';
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3, 3600)),
  null, 'a second call in the first interview fits the student cap'
);
select is(
  (select retry_after between 3590 and 3600
   from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3, 3600)),
  true, 'retry_after waits for the slot that frees up last'
);

select throws_ok(
  $$select * from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 0, 3, 3600)$$,
  '22023', null, 'caps must be positive'
);

-- The voice agent reads prompts and titles as plain text; only brain-teaser
-- solutions are HTML, and they never reach the agent.
select is(
  (select count(*)::int from public.questions
   where prompt ~* '</?(p|br|b|strong|i|em|u|ul|ol|li|sup|sub|code|div|span)\s*/?>'
      or title ~* '</?(p|br|b|strong|i|em|u|ul|ol|li|sup|sub|code|div|span)\s*/?>'),
  0, 'question prompts and titles carry no HTML'
);

select * from finish();
rollback;
