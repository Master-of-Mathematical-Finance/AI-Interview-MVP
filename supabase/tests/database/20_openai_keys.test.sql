-- A student's own OpenAI key is kept encrypted, for the backend only (issue #230).
begin;
select plan(22);

select has_table('public', 'openai_keys', 'keys have a table');
select columns_are(
  'public', 'openai_keys', array['user_id', 'encrypted_key', 'last_four', 'saved_at'],
  'with the student, the encrypted key, its last four characters and when it was saved'
);
select col_is_pk('public', 'openai_keys', 'user_id', 'one row per student');
select ok(
  (select relrowsecurity from pg_class where oid = 'public.openai_keys'::regclass),
  'row level security is on'
);
select is(
  (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'openai_keys'),
  0, 'with no policies'
);
select table_privs_are('public', 'openai_keys', 'authenticated', array[]::text[], 'authenticated cannot touch keys');
select table_privs_are('public', 'openai_keys', 'anon', array[]::text[], 'anon cannot touch keys');
select table_privs_are('public', 'openai_keys', 'service_role', array[]::text[], 'nor can the secret API key');
select is(
  (select count(*)::int from unnest(array['anon', 'authenticated', 'service_role']) as api(name)
   where has_any_column_privilege(name, 'public.openai_keys', 'select, insert, update, references')),
  0, 'not even one column of them'
);

insert into auth.users (id, email) values
  ('acacacac-0000-0000-0000-000000000001', 'ann@mail.utoronto.ca'),
  ('acacacac-0000-0000-0000-000000000002', 'ben@mail.utoronto.ca');
prepare save(uuid, text, text) as
  insert into public.openai_keys (user_id, encrypted_key, last_four) values ($1, $2, $3);

select lives_ok(
  $$execute save('acacacac-0000-0000-0000-000000000001', 'v1:c2VhbGVk', 'wxyz')$$,
  'an encrypted key is saved'
);
select isnt(
  (select saved_at from public.openai_keys where user_id = 'acacacac-0000-0000-0000-000000000001'),
  null, 'with the time it was'
);
select throws_ok(
  $$execute save('acacacac-0000-0000-0000-000000000001', 'v1:b3RoZXI=', 'abcd')$$,
  '23505', null, 'a student has one key'
);
select throws_ok(
  $$execute save('acacacac-0000-0000-0000-000000000002', 'not-encrypted-wxyz', 'wxyz')$$,
  '23514', null, 'a plain key is refused'
);
select throws_ok(
  $$execute save('acacacac-0000-0000-0000-000000000002', 'v1:not-encrypted-wxyz', 'wxyz')$$,
  '23514', null, 'even one marked as encrypted'
);
select throws_ok(
  $$execute save('acacacac-0000-0000-0000-000000000002', 'v1:c2VhbGVk', 'rest-wxyz')$$,
  '23514', null, 'and more of it than its last four characters'
);
select lives_ok(
  $$execute save('acacacac-0000-0000-0000-000000000002', 'v1:YmVu', 'abcd')$$,
  'another student has their own'
);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"acacacac-0000-0000-0000-000000000001","role":"authenticated"}', true);
select throws_ok('select * from public.openai_keys', '42501', null, 'a signed-in student cannot read even their own row');
select throws_ok('delete from public.openai_keys', '42501', null, 'or change it, except through the backend');
set local role service_role;
select throws_ok('select encrypted_key from public.openai_keys', '42501', null, 'the secret API key reads no encrypted key');
select throws_ok($$update public.openai_keys set encrypted_key = 'v1:YmVu'$$, '42501', null, 'or replaces one');
reset role;

delete from auth.users where id = 'acacacac-0000-0000-0000-000000000001';
select results_eq(
  'select user_id from public.openai_keys',
  array['acacacac-0000-0000-0000-000000000002'::uuid], 'a deleted account takes its key with it, and no other'
);
select is(
  (select count(*)::int from auth.users where id = 'acacacac-0000-0000-0000-000000000002'), 1,
  'and the other student stays'
);

select * from finish();
rollback;
