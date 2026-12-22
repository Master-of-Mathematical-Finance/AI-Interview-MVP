-- What a turn may be: a marker, a line, the record of an explanation, or a hint or
-- key point on the board (issues #152, #205, #216).
begin;
select plan(14);

insert into auth.users (id, email) values ('adadadad-0000-0000-0000-000000000001', 'ad@mail.utoronto.ca');
insert into public.interview_sessions (id, user_id, track_id) values
  ('5d5d5d5d-0000-0000-0000-000000000001', 'adadadad-0000-0000-0000-000000000001', (select id from public.tracks where slug = 'mixed'));
insert into public.questions (id, topic, difficulty, prompt) values
  ('9d9d9d9d-0000-0000-0000-000000000001', 'quant', 2, 'How many flips until two heads in a row?');

prepare turn(text) as
  insert into public.session_turns (session_id, speaker, content, question_id, attempt_id, kind) values
    ('5d5d5d5d-0000-0000-0000-000000000001', 'interviewer', 'A turn.', '9d9d9d9d-0000-0000-0000-000000000001',
     'a0000000-0000-0000-0000-000000000001', $1);

select lives_ok($$execute turn('explained')$$, 'the record of an explanation is stored');
select results_eq(
  $$select question_id, attempt_id from public.session_turns where kind = 'explained'$$,
  $$values ('9d9d9d9d-0000-0000-0000-000000000001'::uuid, 'a0000000-0000-0000-0000-000000000001'::uuid)$$,
  'with its question and attempt'
);
select lives_ok($$execute turn('marker')$$, 'so is a marker');
select lives_ok($$execute turn('line')$$, 'and a line');
select lives_ok($$execute turn(null)$$, 'and a turn with no kind');
select lives_ok($$execute turn('hint')$$, 'a hint on the board is stored');
select lives_ok($$execute turn('point')$$, 'so is a key point');
select results_eq(
  $$select kind, question_id, attempt_id from public.session_turns where kind in ('hint', 'point') order by kind$$,
  $$values
    ('hint', '9d9d9d9d-0000-0000-0000-000000000001'::uuid, 'a0000000-0000-0000-0000-000000000001'::uuid),
    ('point', '9d9d9d9d-0000-0000-0000-000000000001'::uuid, 'a0000000-0000-0000-0000-000000000001'::uuid)$$,
  'with their question and attempt'
);
select throws_ok($$execute turn('slide')$$, '23514', null, 'any other kind is refused');
select throws_ok($$execute turn('')$$, '23514', null, 'a blank one too');
select matches(
  col_description('public.session_turns'::regclass, (
    select attnum from pg_attribute
    where attrelid = 'public.session_turns'::regclass and attname = 'kind')),
  'explained: the interviewer started explaining',
  'the comment says what the record means'
);
select matches(
  col_description('public.session_turns'::regclass, (
    select attnum from pg_attribute
    where attrelid = 'public.session_turns'::regclass and attname = 'kind')),
  'hint, point: a hint or a key point the interviewer put on the board',
  'and what is on the board'
);

-- A student reads what was on their own board, and nobody else's.
set local role authenticated;
set local request.jwt.claims to '{"sub": "adadadad-0000-0000-0000-000000000001", "role": "authenticated"}';
select is(
  (select count(*) from public.session_turns where kind in ('hint', 'point')),
  2::bigint,
  'a student reads their own board'
);
set local request.jwt.claims to '{"sub": "adadadad-0000-0000-0000-000000000002", "role": "authenticated"}';
select is_empty(
  $$select 1 from public.session_turns where kind in ('hint', 'point')$$,
  'and not another student''s'
);
reset role;

select * from finish();
rollback;
