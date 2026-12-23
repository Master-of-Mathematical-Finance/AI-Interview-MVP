begin;
select plan(11);

-- The flag exists, is required and defaults to askable.
select has_column('public', 'questions', 'askable', 'questions has askable');
select col_type_is('public', 'questions', 'askable', 'boolean', 'askable is a boolean');
select col_not_null('public', 'questions', 'askable', 'askable is not null');
select col_default_is('public', 'questions', 'askable', 'true', 'askable defaults to true');

-- Every reviewed note-style row (#88) and every row that needs material the student never
-- sees (#276) is not askable, and nothing else is.
select set_eq(
  $$select slug from public.questions where not askable$$,
  $$values
    ('iq-bmo-capital-markets-008'), ('iq-bmo-global-asset-management-030'),
    ('iq-cibc-capital-markets-034'), ('iq-cibc-capital-markets-040'),
    ('iq-manulife-074'), ('iq-manulife-076'), ('iq-manulife-077'),
    ('iq-omers-101'), ('iq-omers-103'),
    ('iq-optrust-117'), ('iq-optrust-123'), ('iq-optrust-126'), ('iq-optrust-128'),
    ('iq-optrust-130'), ('iq-picton-investments-170'),
    ('iq-rbc-216'), ('iq-rbc-249'), ('iq-rbc-252'), ('iq-rbc-257'),
    ('iq-rbc-capital-markets-265'), ('iq-rbc-capital-markets-281'),
    ('iq-rbc-capital-markets-285'),
    ('iq-bmo-capital-markets-016'), ('iq-cortland-credit-046'),
    ('iq-manulife-081'), ('iq-manulife-083'), ('iq-manulife-085'),
    ('iq-national-bank-088'), ('iq-optrust-115'), ('iq-rbc-235')$$,
  'exactly the reviewed rows are not askable'
);
select is(
  (select count(*)::int from public.questions
   where prompt ~* 'given (a |an )?(python )?(code snippet|function|class definition|table)' and askable),
  0,
  'no question about unseen code or a table is askable'
);

-- No row is deleted: the bank keeps all of its questions.
select is((select count(*)::int from public.questions where source = 'interview'), 297, 'still 297 interview questions');
select is((select count(*)::int from public.questions where source = 'mock'), 172, 'still 172 mock-interview questions');

-- Real questions stay askable.
select ok(
  (select askable from public.questions where slug = 'mq-behavioral-003'),
  'a real mock question stays askable'
);
select ok(
  (select bool_and(askable) from public.questions where source = 'brainteaser'),
  'every brain teaser stays askable'
);

-- A prompt that says it was not recorded is never askable.
select is(
  (select count(*)::int from public.questions where prompt ilike '%not recorded%' and askable),
  0,
  'no "not recorded" row is askable'
);

select * from finish();
rollback;
