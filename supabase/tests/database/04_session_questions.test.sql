begin;
select plan(9);

select has_table('public', 'session_questions', 'session_questions exists');
select col_is_pk('public', 'session_questions', array['session_id', 'question_id'], 'one row per question per session');
select col_not_null('public', 'session_questions', 'position', 'position is required');

insert into auth.users (id, email) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'alice@mail.utoronto.ca'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bob@mail.utoronto.ca');

insert into public.interview_sessions (id, user_id, track_id) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', (select id from public.tracks limit 1)),
  ('b0000000-0000-0000-0000-000000000001', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', (select id from public.tracks limit 1));

insert into public.session_questions (session_id, question_id, position) values
  ('a0000000-0000-0000-0000-000000000001', (select id from public.questions where slug = 'iq-aon-001'), 0),
  ('b0000000-0000-0000-0000-000000000001', (select id from public.questions where slug = 'iq-aon-002'), 0);

set local role anon;
select throws_ok('select count(*) from public.session_questions', '42501', null, 'anon cannot read session questions');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

select is(
  (select array_agg(q.slug) from public.session_questions sq join public.questions q on q.id = sq.question_id),
  array['iq-aon-001'],
  'Alice sees only her own session''s questions'
);
select throws_ok(
  $$insert into public.session_questions (session_id, question_id) values
    ('a0000000-0000-0000-0000-000000000001', (select id from public.questions where slug = 'iq-aon-003'))$$,
  '42501', null, 'signed-in users cannot add session questions'
);
select throws_ok(
  'delete from public.session_questions',
  '42501', null, 'signed-in users cannot delete session questions'
);
reset role;

delete from public.interview_sessions where id = 'a0000000-0000-0000-0000-000000000001';
select is(
  (select count(*)::int from public.session_questions where session_id = 'a0000000-0000-0000-0000-000000000001'),
  0,
  'deleting a session removes its questions'
);
select throws_ok(
  $$insert into public.session_questions (session_id, question_id) values
    ('b0000000-0000-0000-0000-000000000001', (select id from public.questions where slug = 'iq-aon-002'))$$,
  '23505', null, 'a question appears once per session'
);

select * from finish();
rollback;
