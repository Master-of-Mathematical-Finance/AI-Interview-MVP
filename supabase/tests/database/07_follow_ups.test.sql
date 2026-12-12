begin;
select plan(6);

select has_column('public', 'questions', 'follow_ups', 'questions have follow_ups');
select col_not_null('public', 'questions', 'follow_ups', 'follow_ups is never null');

-- 24 of the 25 brain teasers come with follow-up questions; the bank questions have none.
select is(
  (select count(*)::int from public.questions
   where source = 'brainteaser' and jsonb_array_length(follow_ups) > 0),
  24,
  '24 brain teasers have follow-ups'
);
select is(
  (select follow_ups from public.questions where slug = 'lockers'),
  '["Which lockers have been toggled exactly twice?"]'::jsonb,
  'the lockers teaser keeps its follow-up'
);
select is(
  (select count(*)::int from public.questions
   where source in ('interview', 'mock') and follow_ups <> '[]'::jsonb),
  0,
  'interview and mock questions have no follow-ups'
);
select throws_ok(
  $$update public.questions set follow_ups = '{}'::jsonb where slug = 'lockers'$$,
  '23514',
  null,
  'follow_ups must be a JSON array'
);

select * from finish();
rollback;
