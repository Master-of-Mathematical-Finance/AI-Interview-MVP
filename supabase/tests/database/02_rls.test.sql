begin;
select plan(16);

-- Two students and a session each (created as the superuser, before switching role)
insert into auth.users (id, email) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'alice@mail.utoronto.ca'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bob@mail.utoronto.ca');

insert into public.interview_sessions (id, user_id, track_id) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', (select id from public.tracks limit 1)),
  ('b0000000-0000-0000-0000-000000000001', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', (select id from public.tracks limit 1));

insert into public.session_turns (session_id, speaker, content) values
  ('b0000000-0000-0000-0000-000000000001', 'candidate', 'Bob''s answer');

insert into public.feedback (session_id, overall_score, summary) values
  ('b0000000-0000-0000-0000-000000000001', 3.5, 'Bob''s feedback');

-- Anonymous visitors see nothing
set local role anon;
select throws_ok('select count(*) from public.tracks', '42501', null, 'anon cannot read tracks');
select throws_ok('select count(*) from public.interview_sessions', '42501', null, 'anon cannot read sessions');
reset role;

-- Act as Alice
set local role authenticated;
set local request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';

select ok((select count(*) from public.tracks) > 0, 'signed-in user can read tracks');
select ok((select count(*) from public.questions) > 0, 'signed-in user can read questions');
select throws_ok(
  $$insert into public.tracks (slug, name, kind) values ('hack', 'Hack', 'role')$$,
  '42501', null, 'signed-in user cannot write tracks'
);

select is(
  (select array_agg(id::text) from public.interview_sessions),
  array['a0000000-0000-0000-0000-000000000001'],
  'Alice sees only her own session'
);
select is((select count(*)::int from public.session_turns), 0, 'Alice cannot read Bob''s turns');
select is((select count(*)::int from public.feedback), 0, 'Alice cannot read Bob''s feedback');

select throws_ok(
  $$insert into public.interview_sessions (track_id) values ((select id from public.tracks limit 1))$$,
  '42501', null, 'Alice cannot start a session directly (the backend does)'
);
select throws_ok(
  $$insert into public.interview_sessions (user_id, track_id)
    values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', (select id from public.tracks limit 1))$$,
  '42501', null, 'Alice cannot create a session for Bob'
);

select throws_ok(
  $$insert into public.session_turns (session_id, speaker, content)
    values ('a0000000-0000-0000-0000-000000000001', 'interviewer', 'Fake question')$$,
  '42501', null, 'Alice cannot add turns directly, even to her own session'
);
select throws_ok(
  $$insert into public.session_turns (session_id, speaker, content)
    values ('b0000000-0000-0000-0000-000000000001', 'candidate', 'Injected')$$,
  '42501', null, 'Alice cannot add turns to Bob''s session'
);
select throws_ok(
  $$insert into public.feedback (session_id, overall_score)
    values ('a0000000-0000-0000-0000-000000000001', 5)$$,
  '42501', null, 'students cannot write their own feedback'
);

select throws_ok(
  $$update public.interview_sessions set status = 'scored'
    where id = 'a0000000-0000-0000-0000-000000000001'$$,
  '42501', null, 'Alice cannot mark her own session scored'
);
select throws_ok(
  $$update public.interview_sessions set status = 'completed'
    where id = 'b0000000-0000-0000-0000-000000000001'$$,
  '42501', null, 'Alice cannot update Bob''s session'
);
reset role;
select is(
  (select status::text from public.interview_sessions where id = 'b0000000-0000-0000-0000-000000000001'),
  'active',
  'Bob''s session is unchanged'
);

select * from finish();
rollback;
