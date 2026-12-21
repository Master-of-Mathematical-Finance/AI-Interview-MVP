begin;
select plan(47);

-- Shape and access ------------------------------------------------------------

select has_table('public', 'voice_calls', 'voice_calls exists');
select ok(
  (select relrowsecurity from pg_class where oid = 'public.voice_calls'::regclass),
  'voice_calls has RLS on'
);
select table_privs_are('public', 'voice_calls', 'authenticated', array[]::text[], 'authenticated has no access to voice_calls');
select table_privs_are('public', 'voice_calls', 'anon', array[]::text[], 'anon has no access to voice_calls');
select ok(
  not has_function_privilege('authenticated', 'public.reserve_voice_call(uuid, uuid, integer, integer)', 'execute'),
  'authenticated cannot reserve calls'
);
select ok(
  not has_function_privilege('anon', 'public.reserve_voice_call(uuid, uuid, integer, integer)', 'execute'),
  'anon cannot reserve calls'
);
select fk_ok(
  'public', 'voice_calls', array['session_id', 'user_id'],
  'public', 'interview_sessions', array['id', 'user_id'],
  'a call names its interview and that interview''s owner together'
);
select is(
  (select count(*)::int from pg_constraint where conrelid = 'public.voice_calls'::regclass and contype = 'f'),
  1, 'a call has no key straight to the student, only through the interview'
);

insert into auth.users (id, email) values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'dana@mail.utoronto.ca'),
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'eve@mail.utoronto.ca'),
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'cal@mail.utoronto.ca');
insert into public.interview_sessions (id, user_id, track_id) values
  ('c0000000-0000-0000-0000-000000000001', 'cccccccc-cccc-cccc-cccc-cccccccccccc', (select id from public.tracks where slug = 'mixed')),
  ('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', (select id from public.tracks where slug = 'mixed')),
  ('d0000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', (select id from public.tracks where slug = 'mixed')),
  ('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', (select id from public.tracks where slug = 'mixed'));
insert into public.interview_sessions (id, user_id, track_id, status) values
  ('d0000000-0000-0000-0000-000000000003', 'dddddddd-dddd-dddd-dddd-dddddddddddd', (select id from public.tracks where slug = 'mixed'), 'completed');

-- Bad input -------------------------------------------------------------------

select throws_ok(
  $$select * from public.reserve_voice_call('e0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)$$,
  '22023', null, 'an interview cannot be charged to a student who does not own it'
);
select throws_ok(
  $$select * from public.reserve_voice_call('d0000000-0000-0000-0000-000000000003', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)$$,
  '55000', null, 'a finished interview cannot start a call'
);
select is((select count(*)::int from public.voice_calls), 0, 'a mismatched pair records nothing');
select throws_ok(
  $$insert into public.voice_calls (session_id, user_id) values ('e0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd')$$,
  '23503', null, 'the table itself refuses a call charged to another student'
);
select throws_ok(
  $$select * from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 0, 3)$$,
  '22023', null, 'caps must be positive'
);
select throws_ok(
  $$select * from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', null, 3)$$,
  '22023', null, 'a null interview cap is refused, not ignored'
);
select throws_ok(
  $$select * from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, null)$$,
  '22023', null, 'a null student cap is refused, not ignored'
);
select throws_ok(
  $$select * from public.reserve_voice_call(null, 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)$$,
  '22023', null, 'a null interview is refused'
);

-- Caps ------------------------------------------------------------------------

-- Two calls per interview, three per student, per hour.
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  null, 'first call in the interview is recorded'
);
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  null, 'second call in the interview is recorded'
);
select is(
  (select row(call_id is null, retry_after between 3590 and 3600)::text
   from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  '(t,t)', 'a third call in the interview is refused until the oldest leaves the hour'
);
select is(
  (select count(*)::int from public.voice_calls where session_id = 'd0000000-0000-0000-0000-000000000001'),
  2, 'a refused call is not recorded'
);
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  null, 'the student can still call from another interview'
);
select is(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  null, 'the student cap counts calls across interviews'
);
select isnt(
  (select call_id from public.reserve_voice_call('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 2, 3)),
  null, 'another student has their own cap'
);

-- A released call frees its slot at once.
delete from public.voice_calls
  where id = (select max(id) from public.voice_calls where session_id = 'd0000000-0000-0000-0000-000000000001');
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  null, 'a released call frees its slot'
);

-- The hour ----------------------------------------------------------------------

-- Calls that left the hour stop counting and are removed.
update public.voice_calls set started_at = clock_timestamp() - interval '2 hours'
  where session_id = 'd0000000-0000-0000-0000-000000000001';
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  null, 'calls older than an hour do not count'
);
select is(
  (select count(*)::int from public.voice_calls
   where user_id = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
     and started_at < clock_timestamp() - interval '1 hour'),
  0, 'the student''s expired calls are deleted when they reserve'
);
-- A call 50 minutes old is kept and still counts, whoever reserves next.
update public.voice_calls set started_at = clock_timestamp() - interval '50 minutes'
  where session_id = 'd0000000-0000-0000-0000-000000000002';
select isnt(
  (select call_id from public.reserve_voice_call('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 2, 3)),
  null, 'another student reserves'
);
select is(
  (select count(*)::int from public.voice_calls where session_id = 'd0000000-0000-0000-0000-000000000002'),
  1, 'calls still inside the hour are kept'
);

-- When both caps are hit, the later of the two frees-up times wins: the
-- interview's cap frees in about an hour, the student's in about 10 minutes.
select isnt(
  (select call_id from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  null, 'a second call in the first interview fits the student cap'
);
select is(
  (select retry_after between 3590 and 3600
   from public.reserve_voice_call('d0000000-0000-0000-0000-000000000001', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 2, 3)),
  true, 'retry_after waits for the slot that frees up last'
);
select is(
  (select retry_after between 590 and 600
   from public.reserve_voice_call('d0000000-0000-0000-0000-000000000002', 'dddddddd-dddd-dddd-dddd-dddddddddddd', 5, 3)),
  true, 'with only the student cap hit, retry_after waits for its oldest call'
);

-- Over a cap of 2, a new call fits once all but the newest call have left the
-- hour: the retry waits for the second-newest call, not the oldest.
insert into public.voice_calls (session_id, user_id, started_at) values
  ('c0000000-0000-0000-0000-000000000001', 'cccccccc-cccc-cccc-cccc-cccccccccccc', clock_timestamp() - interval '50 minutes'),
  ('c0000000-0000-0000-0000-000000000001', 'cccccccc-cccc-cccc-cccc-cccccccccccc', clock_timestamp() - interval '30 minutes'),
  ('c0000000-0000-0000-0000-000000000001', 'cccccccc-cccc-cccc-cccc-cccccccccccc', clock_timestamp() - interval '10 minutes');
select is(
  (select retry_after between 1790 and 1800
   from public.reserve_voice_call('c0000000-0000-0000-0000-000000000001', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 2, 5)),
  true, 'over the interview cap, retry_after waits for the second-newest of three calls'
);
select is(
  (select retry_after between 1790 and 1800
   from public.reserve_voice_call('c0000000-0000-0000-0000-000000000001', 'cccccccc-cccc-cccc-cccc-cccccccccccc', 5, 2)),
  true, 'over the student cap, retry_after waits for the second-newest of three calls'
);

-- Pruning -----------------------------------------------------------------------

insert into public.voice_calls (session_id, user_id, started_at) values
  ('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', clock_timestamp() - interval '3 hours'),
  ('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', clock_timestamp() - interval '2 hours'),
  ('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', clock_timestamp() - interval '90 minutes'),
  ('e0000000-0000-0000-0000-000000000001', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', clock_timestamp() - interval '10 minutes');
-- Well inside the hour, so none of them can leave it while the test runs.
create temporary table calls_in_the_hour on commit drop as
  select id, user_id from public.voice_calls where started_at > clock_timestamp() - interval '55 minutes';
select ok(
  (select count(distinct user_id) from calls_in_the_hour) >= 2,
  'the calls inside the hour include more than one student''s'
);
select is(public.prune_voice_calls(2), 2, 'pruning deletes at most a batch of expired calls');
select is(public.prune_voice_calls(), 1, 'pruning deletes the rest of the expired calls');
select is(
  (select count(*)::int from calls_in_the_hour c where not exists (select 1 from public.voice_calls v where v.id = c.id)),
  0, 'pruning keeps every call inside the hour'
);
select is(
  (select count(*)::int from public.voice_calls where started_at <= clock_timestamp() - interval '1 hour'),
  0, 'no expired call is left'
);
select ok(
  not has_function_privilege('authenticated', 'public.prune_voice_calls(integer)', 'execute'),
  'authenticated cannot prune calls'
);
select ok(
  not has_function_privilege('anon', 'public.prune_voice_calls(integer)', 'execute'),
  'anon cannot prune calls'
);
select is(
  (select row(schedule, command, active)::text from cron.job where jobname = 'prune-voice-calls'),
  row('* * * * *', 'select public.prune_voice_calls(5000)', true)::text,
  'an active scheduled job prunes expired calls every minute'
);

-- Cascades ----------------------------------------------------------------------

delete from public.interview_sessions where id = 'd0000000-0000-0000-0000-000000000002';
select is(
  (select count(*)::int from public.voice_calls where session_id = 'd0000000-0000-0000-0000-000000000002'),
  0, 'deleting an interview deletes its calls'
);
delete from auth.users where id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
select is(
  (select count(*)::int from public.voice_calls where user_id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'),
  0, 'deleting a student deletes their calls'
);

-- Plain-text prompts ------------------------------------------------------------

-- The voice agent reads titles, prompts, follow-ups and hints as plain text;
-- only brain-teaser solutions (and their reference answers) are HTML, and they
-- never reach the agent. A tag candidate is any of:
-- * an element tag, however its attributes are written: `<` (or `</`), a
--   letter, the rest of the name as HTML reads it (up to a space, `/` or `>`),
--   then optionally a space or `/` and anything up to the closing `>`. So
--   <my-card_v2 x>, <img/src=x> and <span data-label=a"b>text count, quoted
--   `<` and `>` included;
-- * a comment, declaration or CDATA section: `<!--`, `<!` and a letter, or
--   `<![`, up to a `>`;
-- * a processing instruction: `<?` and a letter, up to a `>`.
-- Comparisons, spaced (a < b) or not (x<y and y<z), don't count. An unspaced
-- `<` then `>` reads as a tag, though: x<y and z>w is `<y and z>` to HTML too.
-- The bank writes such inequalities spaced (x < y and z > w), which this check
-- holds it to, rather than narrowing the pattern and letting real tags through.
create function pg_temp.has_tag(t text) returns boolean language sql immutable as $f$
  select t ~ $re$</?[A-Za-z][^\s/<>]*(?:[\s/][^>]*)?>|<!(?:--|\[|[A-Za-z])[^>]*>|<\?[A-Za-z][^>]*>$re$
$f$;
select is(
  (select array_agg(pg_temp.has_tag(sample) order by n)
   from (values
     (1, '<p class="intro">'), (2, '<a href="x">'), (3, '<img src=x/>'), (4, '</div>'), (5, '<br/>'),
     (6, '<img alt="x < y" src="x">'), (7, $s$<span title='a > b'>$s$), (8, '<em>'),
     (9, 'P(X < 0) > 1/2'), (10, 'a < b and c > d'), (11, 'E[X] >= 0 <= 1'),
     (12, '<my-card_v2 title="x">'), (13, '<x-y.z data-a=1>'), (14, '<my_el/>'),
     (15, '<img/src=x>'), (16, '<svg/onload=go()>'), (17, '<a href="x"/>'),
     (18, '<span data-label=a"b>text'), (19, '<p'), (20, 'x<y'),
     (21, 'Assume x<y and y<z.'), (22, 'If a<b, is a^2<b^2?'), (23, '<td  colspan=2 >'),
     (24, 'Before <!-- hidden --> after'), (25, '<!DOCTYPE html>'), (26, '<![CDATA[x]]>'),
     (27, '<?xml version="1.0"?>'), (28, 'Is 3 < !p or p! > 3?'), (29, 'x<!y'), (30, 'n < ?'),
     (31, 'x<y and z>w'), (32, 'x < y and z > w')
   ) as s(n, sample)),
  array[true, true, true, true, true, true, true, true, false, false, false, true, true, true, true, true, true,
        true, false, false, false, false, true,
        true, true, true, true, false, false, false,
        true, false],
  'the tag pattern catches tags, comments and declarations, and spares comparisons'
);
select ok(
  (select count(*) from public.questions) > 0
    and (select count(*) from public.questions where source = 'brainteaser') > 0,
  'the question bank, brain teasers included, is loaded'
);
select is(
  (select count(*)::int from public.questions q
   where pg_temp.has_tag(q.prompt) or pg_temp.has_tag(q.title) or pg_temp.has_tag(q.hint)
      or exists (select 1 from jsonb_array_elements_text(q.follow_ups) f where pg_temp.has_tag(f))),
  0, 'nothing the voice agent reads carries HTML'
);
select is(
  (select count(*)::int from public.questions
   where source <> 'brainteaser' and (pg_temp.has_tag(solution) or pg_temp.has_tag(reference_answer))),
  0, 'only brain-teaser solutions are HTML'
);

select * from finish();
rollback;
