-- Each turn can carry its attempt, and each save its batch (issue #96).
begin;
select plan(18);

select has_column('public', 'session_turns', 'attempt_id', 'turns can name their attempt');
select col_type_is('public', 'session_turns', 'attempt_id', 'uuid', 'an attempt is a UUID');
select col_is_null('public', 'session_turns', 'attempt_id', 'the attempt is optional');

select has_table('public', 'session_turn_batches', 'stored batches are recorded');
select col_is_pk('public', 'session_turn_batches', array['session_id', 'batch_id'], 'a batch is stored once per session');
select col_not_null('public', 'session_turn_batches', 'batch_id', 'a batch has an id');
select has_column('public', 'session_turn_batches', 'created_at', 'a batch records when it was stored');
select col_not_null('public', 'session_turn_batches', 'created_at', 'the time is always set');
select col_has_default('public', 'session_turn_batches', 'created_at', 'the time is filled in');
select is(
  (select relrowsecurity from pg_class where oid = 'public.session_turn_batches'::regclass),
  true,
  'RLS is on'
);
select is(
  (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'session_turn_batches'),
  0,
  'no policies: only the backend uses it'
);
-- Every table privilege PostgreSQL 17 has: a role holding any one of them fails.
select ok(
  not has_table_privilege('authenticated', 'public.session_turn_batches',
    'select, insert, update, delete, truncate, references, trigger, maintain'),
  'signed-in students have no privilege on it'
);
select ok(
  not has_table_privilege('anon', 'public.session_turn_batches',
    'select, insert, update, delete, truncate, references, trigger, maintain'),
  'anonymous visitors have no privilege on it'
);

insert into auth.users (id, email) values ('abababab-abab-abab-abab-abababababab', 'ab@mail.utoronto.ca');
insert into public.interview_sessions (id, user_id, track_id) values
  ('ab000000-0000-0000-0000-000000000001', 'abababab-abab-abab-abab-abababababab', (select id from public.tracks where slug = 'mixed'));
insert into public.session_turn_batches (session_id, batch_id) values
  ('ab000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001');

select throws_ok(
  $$insert into public.session_turn_batches (session_id, batch_id) values
    ('ab000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001')$$,
  '23505', null, 'the same batch can''t be stored twice'
);
select ok(
  (select created_at is not null and created_at <= now() from public.session_turn_batches
   where session_id = 'ab000000-0000-0000-0000-000000000001'),
  'a batch stored without a time gets one'
);
insert into public.session_turns (session_id, speaker, content, attempt_id) values
  ('ab000000-0000-0000-0000-000000000001', 'candidate', 'An answer.', 'a0000000-0000-0000-0000-000000000001');
select is(
  (select attempt_id from public.session_turns
   where session_id = 'ab000000-0000-0000-0000-000000000001' and content = 'An answer.'),
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'a turn keeps its attempt'
);
insert into public.session_turns (session_id, speaker, content) values
  ('ab000000-0000-0000-0000-000000000001', 'candidate', 'A typed answer.');
select is(
  (select attempt_id from public.session_turns
   where session_id = 'ab000000-0000-0000-0000-000000000001' and content = 'A typed answer.'),
  null,
  'a turn saved without an attempt has none'
);

delete from public.interview_sessions where id = 'ab000000-0000-0000-0000-000000000001';
select is(
  (select count(*)::int from public.session_turn_batches where session_id = 'ab000000-0000-0000-0000-000000000001'),
  0,
  'a deleted session''s batches go with it'
);

select * from finish();
rollback;
