-- A reservation is pending until the API holds it (issue #112): it counts from
-- the start, but stops counting by itself once its window lapses unheld, so a
-- call OpenAI refused frees its slot even if the API can't release it.
begin;
select plan(33);

select has_column('public', 'voice_calls', 'pending_until', 'a call records when its reservation lapses');
select ok(
  not has_function_privilege('authenticated', 'public.hold_voice_call(bigint)', 'execute'),
  'authenticated cannot hold calls'
);
select ok(
  not has_function_privilege('anon', 'public.hold_voice_call(bigint)', 'execute'),
  'anon cannot hold calls'
);
select ok(
  not has_function_privilege('authenticated', 'public.reserve_pending_voice_call(uuid, uuid, integer, integer)', 'execute'),
  'authenticated cannot reserve pending calls'
);
select ok(
  not has_function_privilege('anon', 'public.reserve_pending_voice_call(uuid, uuid, integer, integer)', 'execute'),
  'anon cannot reserve pending calls'
);

insert into auth.users (id, email) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'ada@mail.utoronto.ca');
insert into public.interview_sessions (id, user_id, track_id) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', (select id from public.tracks where slug = 'mixed'));

create temporary table reserved (id bigint) on commit drop;
insert into reserved
  select call_id from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5);

select is(
  (select extract(epoch from v.pending_until - v.started_at)::int
   from public.voice_calls v join reserved r on r.id = v.id),
  120, 'a reservation is pending for two minutes'
);
select is(
  (select row(call_id is null, retry_after between 110 and 120)::text
   from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5)),
  '(t,t)', 'a pending reservation counts, and the retry waits for it to lapse'
);

-- The API couldn't release a call OpenAI refused: its window lapses.
update public.voice_calls set pending_until = clock_timestamp() - interval '1 second'
  where id = (select id from reserved);
select isnt(
  (select call_id from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5)),
  null, 'a lapsed reservation no longer counts'
);

-- A held call counts for its whole hour, however long ago its window lapsed.
delete from reserved;
insert into reserved
  select max(id) from public.voice_calls where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
select is(public.hold_voice_call((select id from reserved)), true, 'holding a recorded call says so');
select is(
  (select pending_until from public.voice_calls where id = (select id from reserved)),
  null, 'a held call has no pending window'
);
select is(public.hold_voice_call((select id from reserved)), true, 'holding it again changes nothing');
update public.voice_calls set started_at = clock_timestamp() - interval '10 minutes'
  where id = (select id from reserved);
select is(
  (select row(call_id is null, retry_after between 2990 and 3000)::text
   from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5)),
  '(t,t)', 'a held call counts until it leaves the hour'
);
select is(public.hold_voice_call(-1), false, 'holding a call never recorded says so');

-- With several calls counting, a slot frees when enough of them stop: a
-- pending one lapsing first counts as freeing its slot.
insert into public.voice_calls (session_id, user_id, started_at, pending_until) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
   clock_timestamp() - interval '5 minutes', clock_timestamp() + interval '60 seconds');
select is(
  (select row(call_id is null, retry_after between 50 and 60)::text
   from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 2)),
  '(t,t)', 'over a cap of 2, the retry waits for the first call to stop counting (a lapse)'
);
select is(
  (select row(call_id is null, retry_after between 2990 and 3000)::text
   from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 1)),
  '(t,t)', 'over a cap of 1, the retry waits for the last to stop counting (the held call)'
);
select is(
  (select count(*)::int from public.voice_calls
   where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and pending_until is not null and pending_until < clock_timestamp()),
  1, 'a lapsed reservation is kept until its hour is up (the pruner clears it)'
);

-- A late hold can't put the student over a cap: the lapsed reservation's slot
-- went to another call, so the hold is refused and the lapsed call stays uncounted.
delete from public.voice_calls where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
delete from reserved;
insert into reserved
  select call_id from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5);
update public.voice_calls set pending_until = clock_timestamp() - interval '1 second'
  where id = (select id from reserved);
select isnt(
  (select call_id from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5)),
  null, 'another call takes the lapsed reservation''s slot'
);
select is(public.hold_voice_call((select id from reserved)), false, 'a lapsed reservation can''t be held');
select is(
  (select count(*)::int from public.voice_calls
   where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
     and (pending_until is null or pending_until > clock_timestamp())),
  1, 'so only one call counts against the cap of one'
);

-- The API connects as postgres (backend DATABASE_URL), as it does to reserve.
set local role postgres;
select is(
  public.hold_voice_call((select id from public.voice_calls
    where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and pending_until > clock_timestamp())),
  true, 'the API''s database role can hold the call that took the slot'
);
reset role;

-- reserve_voice_call keeps its meaning while an API that never holds its calls
-- may still be serving: what it records is held, and counts for its hour.
delete from public.voice_calls where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
delete from reserved;
insert into reserved
  select call_id from public.reserve_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5);
select isnt((select id from reserved), null, 'reserve_voice_call still records a call');
select is(
  (select pending_until from public.voice_calls where id = (select id from reserved)),
  null, 'held from the start: it never lapses'
);
select cmp_ok(
  (select retry_after from public.reserve_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5)),
  '>', 3500, 'so the next call waits for it to leave the hour'
);

-- Mid-rollout, the two RPCs share the cap: the legacy one counts a pending
-- reservation, waits for its lapse, and once it lapses records a held call.
delete from public.voice_calls where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
delete from reserved;
insert into reserved
  select call_id from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5);
select is(
  (select row(call_id is null, retry_after between 110 and 120)::text
   from public.reserve_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5)),
  '(t,t)', 'reserve_voice_call counts a pending reservation, and its retry waits for the lapse'
);
update public.voice_calls set pending_until = clock_timestamp() - interval '1 second'
  where id = (select id from reserved);
delete from reserved;
insert into reserved
  select call_id from public.reserve_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 5);
select isnt((select id from reserved), null, 'once it lapses, reserve_voice_call admits the next call');
select is(
  (select pending_until from public.voice_calls where id = (select id from reserved)),
  null, 'and holds it'
);

-- Both caps binding, freeing at different times: the retry waits for the later.
insert into public.interview_sessions (id, user_id, track_id) values
  ('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', (select id from public.tracks where slug = 'mixed'));
delete from public.voice_calls where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
insert into public.voice_calls (session_id, user_id, started_at, pending_until) values
  -- interview 1: a pending call, lapsing in a minute
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
   clock_timestamp() - interval '5 minutes', clock_timestamp() + interval '60 seconds'),
  -- interview 2: a held call, leaving the hour in 50 minutes
  ('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
   clock_timestamp() - interval '10 minutes', null);
select is(
  (select row(call_id is null, retry_after between 2990 and 3000)::text
   from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 1)),
  '(t,t)', 'the interview''s cap frees first (the lapse), the student''s later: the retry waits for the student''s'
);
select is(
  (select row(call_id is null, retry_after between 2990 and 3000)::text
   from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 2)),
  '(t,t)', 'the student''s cap frees first (the lapse), the interview''s later: the retry waits for the interview''s'
);

-- A held call stops counting once it leaves the hour: a replacement is admitted.
delete from public.voice_calls where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
insert into public.voice_calls (session_id, user_id, started_at, pending_until) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
   clock_timestamp() - interval '61 minutes', null);
select isnt(
  (select call_id from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 1)),
  null, 'a held call more than an hour old no longer counts'
);

-- Calls recorded before the migration stay held. The migration's only change
-- to existing rows is its `add column` (20261214000000, line 14): replayed here
-- on a table without the column, with an in-window call already in it.
select col_is_null('public', 'voice_calls', 'pending_until', 'pending_until is nullable');
select col_hasnt_default('public', 'voice_calls', 'pending_until', 'pending_until has no default');
delete from public.voice_calls where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
alter table public.voice_calls drop column pending_until;
insert into public.voice_calls (session_id, user_id, started_at) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
   clock_timestamp() - interval '5 minutes');
alter table public.voice_calls add column pending_until timestamptz;
select is(
  (select row(count(*), count(pending_until))::text from public.voice_calls
   where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  '(1,0)', 'a call recorded before the migration has no pending window: it is held'
);
select is(
  (select row(call_id is null, retry_after between 3290 and 3300)::text
   from public.reserve_pending_voice_call('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, 1)),
  '(t,t)', 'and it uses its slot for the rest of its hour through the pending RPC'
);

select * from finish();
rollback;
