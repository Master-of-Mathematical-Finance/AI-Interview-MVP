begin;
select plan(24);

-- The MMF '27 bank and the brain teasers are all there, each with a unique slug.
select is((select count(*)::int from public.questions where source = 'interview'), 297, '297 interview questions');
select is((select count(*)::int from public.questions where source = 'mock'), 172, '172 mock-interview questions');
select is((select count(*)::int from public.questions where source = 'brainteaser'), 25, '25 brain teasers');
select is(
  (select count(distinct slug)::int from public.questions where source in ('interview', 'mock', 'brainteaser')),
  494,
  'every bank question has a unique slug'
);
select col_is_unique('public', 'questions', 'slug', 'slug is unique');

-- Interview questions keep their firm, role and round.
select is(
  (select count(*)::int from public.questions
   where source = 'interview' and (firm is null or role is null or round is null)),
  0,
  'every interview question has a firm, role and round'
);
select is((select count(distinct firm)::int from public.questions where source = 'interview'), 21, '21 firms');
select is(
  (select row(firm, role, round, topic)::text from public.questions where slug = 'iq-aon-001'),
  row('AON', 'Intern, Client Consulting', 'Round 1', 'behavioral')::text,
  'a sample question keeps its source fields'
);
select is(
  (select count(*)::int from public.questions where source = 'brainteaser' and (title is null or solution is null or difficulty is null)),
  0,
  'brain teasers have a title, difficulty and solution'
);

-- Topic tracks hold exactly their category; Mixed holds everything.
select is(
  (select array_agg(slug order by position) from public.tracks where kind = 'topic'),
  array['mixed', 'behavioral', 'markets', 'finance', 'investments', 'quant', 'coding', 'brainteasers'],
  'topic tracks in display order'
);
select is(
  (select count(*)::int from public.track_questions tq join public.tracks t on t.id = tq.track_id where t.slug = 'mixed'),
  494,
  'Mixed holds all 494 questions'
);
select is(
  (select count(*)::int from public.track_questions tq
   join public.tracks t on t.id = tq.track_id
   join public.questions q on q.id = tq.question_id
   where t.slug <> 'mixed' and t.slug <> q.topic),
  0,
  'every topic track holds only its own category'
);
select is(
  (select count(*)::int from public.track_questions tq join public.tracks t on t.id = tq.track_id where t.slug = 'behavioral'),
  83,
  'Behavioural holds 70 interview + 13 mock questions'
);
select is(
  (select count(*)::int from public.track_questions tq join public.tracks t on t.id = tq.track_id where t.slug = 'brainteasers'),
  25,
  'Brain teasers holds the 25 teasers'
);
select is(
  (select count(*)::int from public.track_questions tq join public.questions q on q.id = tq.question_id where q.is_placeholder),
  0,
  'no placeholder question is in any track'
);

-- New users get their cohort from sign-up metadata.
insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'alice@mail.utoronto.ca', '{"display_name": "Alice", "cohort": "MMF ’27"}'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bob@mail.utoronto.ca', '{}');
select is(
  (select cohort from public.profiles where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  'MMF ’27',
  'cohort is copied from sign-up metadata'
);

-- Marks and submissions: own rows only, read-only through the Data API.
insert into public.question_marks (user_id, question_id, solved_at) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', (select id from public.questions where slug = 'iq-aon-001'), now()),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', (select id from public.questions where slug = 'iq-aon-002'), now());
insert into public.question_submissions (user_id, title, prompt, topic, firm) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Alice', 'Alice''s question', 'quant', 'RBC'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Bob', 'Bob''s question', 'quant', 'TD');

select table_privs_are('public', 'question_marks', 'authenticated', array['SELECT'], 'authenticated only reads marks');
select table_privs_are('public', 'question_submissions', 'authenticated', array['SELECT'], 'authenticated only reads submissions');

set local role anon;
select throws_ok('select count(*) from public.question_marks', '42501', null, 'anon cannot read marks');
select throws_ok('select count(*) from public.question_submissions', '42501', null, 'anon cannot read submissions');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "role": "authenticated"}';
select is(
  (select array_agg(q.slug) from public.question_marks m join public.questions q on q.id = m.question_id),
  array['iq-aon-001'],
  'Alice sees only her own marks'
);
select is(
  (select array_agg(prompt) from public.question_submissions),
  array['Alice''s question'],
  'Alice sees only her own submissions'
);
select throws_ok(
  $$insert into public.question_marks (user_id, question_id)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', (select id from public.questions where slug = 'iq-aon-003'))$$,
  '42501', null, 'signed-in users cannot write marks directly'
);
select throws_ok(
  $$insert into public.question_submissions (user_id, title, prompt, topic, firm)
    values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'x', 'x', 'quant', 'x')$$,
  '42501', null, 'signed-in users cannot write submissions directly'
);
reset role;

select * from finish();
rollback;
