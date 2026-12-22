-- Hints given during an interview are remembered, one per question (issue #185).
begin;
select plan(26);

select has_table('public', 'question_hints', 'hints have a table');
select columns_are(
  'public', 'question_hints',
  array['id', 'user_id', 'session_id', 'question_id', 'hint', 'requested_at', 'failed'],
  'with the student, the session, the question, the hint, when it was requested and whether it failed'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.question_hints'::regclass),
  'row level security is on'
);
select is(
  (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'question_hints'),
  0, 'with no policies'
);
select table_privs_are('public', 'question_hints', 'authenticated', array[]::text[], 'authenticated cannot touch hints');
select table_privs_are('public', 'question_hints', 'anon', array[]::text[], 'anon cannot touch hints');
select has_index('public', 'question_hints', 'question_hints_user_idx', array['user_id', 'requested_at'], 'a student''s last hour is counted from an index');
select is(
  (select pg_get_expr(indpred, indrelid) from pg_index where indexrelid = 'public.question_hints_user_idx'::regclass),
  null, 'which also covers the ones never written'
);
select has_index('public', 'question_hints', 'question_hints_session_idx', array['session_id'], 'the session key is indexed');
select has_index('public', 'question_hints', 'question_hints_question_idx', array['question_id'], 'the question key is indexed');
select is(
  (select confdeltype::text from pg_constraint
   where conrelid = 'public.question_hints'::regclass and confrelid = 'auth.users'::regclass and contype = 'f'
     and conkey = (select array_agg(attnum) from pg_attribute
                   where attrelid = 'public.question_hints'::regclass and attname = 'user_id')),
  'c', 'a hint names its student, and goes with them whatever happens to the session'
);

insert into auth.users (id, email) values
  ('acacacac-0000-0000-0000-000000000001', 'ann@mail.utoronto.ca'),
  ('acacacac-0000-0000-0000-000000000002', 'ben@mail.utoronto.ca');
insert into public.interview_sessions (id, user_id, track_id)
  select s.id, s.user_id, (select id from public.tracks order by position, id limit 1)
  from (values
    ('5e5e5e5e-0000-0000-0000-000000000001'::uuid, 'acacacac-0000-0000-0000-000000000001'::uuid),
    ('5e5e5e5e-0000-0000-0000-000000000002'::uuid, 'acacacac-0000-0000-0000-000000000001'::uuid),
    ('5e5e5e5e-0000-0000-0000-000000000003'::uuid, 'acacacac-0000-0000-0000-000000000002'::uuid)
  ) as s (id, user_id);
insert into public.questions (id, topic, prompt) values
  ('9e9e9e9e-0000-0000-0000-000000000001', 'quant', 'Hint test question one'),
  ('9e9e9e9e-0000-0000-0000-000000000002', 'quant', 'Hint test question two');

prepare hint(uuid, uuid, uuid, text) as
  insert into public.question_hints (user_id, session_id, question_id, hint) values ($1, $2, $3, $4);

select lives_ok(
  $$execute hint('acacacac-0000-0000-0000-000000000001', '5e5e5e5e-0000-0000-0000-000000000001', '9e9e9e9e-0000-0000-0000-000000000001', null)$$,
  'a hint can be requested before it is written'
);
select lives_ok(
  $$execute hint('acacacac-0000-0000-0000-000000000001', '5e5e5e5e-0000-0000-0000-000000000001', '9e9e9e9e-0000-0000-0000-000000000001', null)$$,
  'and requested again while that one is unfinished'
);
select lives_ok(
  $$update public.question_hints set hint = 'Start small.'
    where id = (select max(id) from public.question_hints where session_id = '5e5e5e5e-0000-0000-0000-000000000001')$$,
  'and written beside an unfinished request'
);
select lives_ok(
  $$execute hint('acacacac-0000-0000-0000-000000000001', '5e5e5e5e-0000-0000-0000-000000000001', '9e9e9e9e-0000-0000-0000-000000000002', 'Draw a tree.')$$,
  'another question of the session has its own'
);
select throws_ok(
  $$execute hint('acacacac-0000-0000-0000-000000000001', '5e5e5e5e-0000-0000-0000-000000000001', '9e9e9e9e-0000-0000-0000-000000000001', 'Another.')$$,
  '23505', null, 'a second written hint for the same question of a session is refused'
);
select throws_ok(
  $$execute hint('acacacac-0000-0000-0000-000000000001', '5e5e5e5e-0000-0000-0000-000000000001', '9e9e9e9e-0000-0000-0000-000000000002', '')$$,
  '23514', null, 'an empty hint is refused'
);
select lives_ok(
  $$execute hint('acacacac-0000-0000-0000-000000000001', '5e5e5e5e-0000-0000-0000-000000000002', '9e9e9e9e-0000-0000-0000-000000000001', 'Start small.')$$,
  'another session has its own'
);
select lives_ok(
  $$execute hint('acacacac-0000-0000-0000-000000000002', '5e5e5e5e-0000-0000-0000-000000000003', '9e9e9e9e-0000-0000-0000-000000000002', 'Draw it.')$$,
  'and so does another student'
);
select col_not_null('public', 'question_hints', 'failed', 'a request has failed or it has not');
insert into public.question_hints (user_id, session_id, question_id, requested_at) values
  ('acacacac-0000-0000-0000-000000000002', '5e5e5e5e-0000-0000-0000-000000000003', '9e9e9e9e-0000-0000-0000-000000000001', '2026-01-02 03:04:05+00');
select results_eq(
  $$select failed from public.question_hints where requested_at = '2026-01-02 03:04:05+00'$$,
  array[false], 'a request has not failed until it is said to'
);
update public.question_hints set failed = true
  where user_id = 'acacacac-0000-0000-0000-000000000002' and hint is null;
select results_eq(
  $$select failed, requested_at from public.question_hints
    where user_id = 'acacacac-0000-0000-0000-000000000002' and hint is null$$,
  $$values (true, '2026-01-02 03:04:05+00'::timestamptz)$$,
  'one without a hint can fail, and keeps the time it was requested'
);
delete from public.question_hints where failed;
select throws_ok(
  $$update public.question_hints set failed = true where hint is not null$$,
  '23514', null, 'and one with a hint never has'
);

delete from public.interview_sessions where id = '5e5e5e5e-0000-0000-0000-000000000001';
select is((select count(*)::int from public.question_hints), 2, 'a deleted session takes its hints with it');
delete from public.questions where id = '9e9e9e9e-0000-0000-0000-000000000002';
select is((select count(*)::int from public.question_hints), 1, 'so does a deleted question');
delete from auth.users where id = 'acacacac-0000-0000-0000-000000000001';
select is((select count(*)::int from public.question_hints), 0, 'and a deleted student');

select * from finish();
rollback;
