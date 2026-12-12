begin;
select plan(17);

-- Tables exist
select has_table('public', 'profiles', 'profiles table exists');
select has_table('public', 'tracks', 'tracks table exists');
select has_table('public', 'questions', 'questions table exists');
select has_table('public', 'track_questions', 'track_questions table exists');
select has_table('public', 'interview_sessions', 'interview_sessions table exists');
select has_table('public', 'session_turns', 'session_turns table exists');
select has_table('public', 'feedback', 'feedback table exists');

-- Row-level security is on for every table
select is(
  (select count(*)::int from pg_tables
    where schemaname = 'public'
      and tablename in ('profiles', 'tracks', 'questions', 'track_questions',
                        'interview_sessions', 'session_turns', 'feedback')
      and rowsecurity),
  7,
  'RLS enabled on all 7 tables'
);

-- Key constraints
select col_is_pk('public', 'track_questions', array['track_id', 'question_id'], 'track_questions has composite key');
select col_not_null('public', 'interview_sessions', 'user_id', 'sessions always have an owner');
select col_is_unique('public', 'feedback', 'session_id', 'one feedback row per session');
select col_not_null('public', 'session_turns', 'content', 'turns have content');

-- New auth users get a profile
insert into auth.users (id, email, raw_user_meta_data)
values ('11111111-1111-1111-1111-111111111111', 'alice@mail.utoronto.ca', '{"display_name": "Alice"}');

select is(
  (select display_name from public.profiles where id = '11111111-1111-1111-1111-111111111111'),
  'Alice',
  'profile row created from auth user metadata'
);

-- Check constraints
select throws_ok(
  $$insert into public.questions (topic, difficulty, prompt) values ('probability', 9, 'x')$$,
  '23514',
  null,
  'difficulty must be between 1 and 5'
);
select throws_ok(
  $$insert into public.tracks (slug, name, kind) values ('x', 'X', 'club')$$,
  '23514',
  null,
  'track kind must be role, firm or topic'
);

-- The question bank is loaded by migrations (see 06_question_bank.test.sql)
select ok((select count(*) from public.tracks where kind = 'topic') = 8, 'migrations add the topic tracks');
select ok(
  not exists (select 1 from public.questions where is_placeholder),
  'no placeholder questions are seeded'
);

select * from finish();
rollback;
