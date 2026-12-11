begin;
select plan(15);

-- The profile trigger function is not callable through the Data API (advisor lints 0028/0029).
select ok(
  not has_function_privilege('anon', 'public.handle_new_user()', 'execute'),
  'anon cannot execute handle_new_user'
);
select ok(
  not has_function_privilege('authenticated', 'public.handle_new_user()', 'execute'),
  'authenticated cannot execute handle_new_user'
);

-- ...but it still runs as the trigger on new auth users.
insert into auth.users (id, email)
  values ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'carol@mail.utoronto.ca');
select is(
  (select count(*)::int from public.profiles where id = 'cccccccc-cccc-cccc-cccc-cccccccccccc'),
  1,
  'a new auth user still gets a profile'
);

-- Signed-in users only read; the backend does every write.
select table_privs_are('public', 'profiles', 'authenticated', array['SELECT'], 'authenticated only reads profiles');
select table_privs_are('public', 'interview_sessions', 'authenticated', array['SELECT'], 'authenticated only reads sessions');
select table_privs_are('public', 'session_turns', 'authenticated', array['SELECT'], 'authenticated only reads turns');
select table_privs_are('public', 'feedback', 'authenticated', array['SELECT'], 'authenticated only reads feedback');
select table_privs_are('public', 'session_questions', 'authenticated', array['SELECT'], 'authenticated only reads session questions');
select table_privs_are('public', 'tracks', 'authenticated', array['SELECT'], 'authenticated only reads tracks');

-- Foreign keys have covering indexes (advisor lint 0001).
select has_index('public', 'interview_sessions', 'interview_sessions_track_idx', array['track_id']);
select has_index('public', 'session_turns', 'session_turns_question_idx', array['question_id']);

-- Every table in the exposed schema has RLS on, including ones added later.
select is(
  (select array_agg(c.relname::text) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  null,
  'every public table has row-level security enabled'
);

-- Supabase Auth can run the sign-up hook.
select ok(
  has_function_privilege('supabase_auth_admin', 'public.hook_before_user_created(jsonb)', 'execute'),
  'supabase_auth_admin can execute the sign-up hook'
);

-- New objects in public are not exposed by default.
create table public.zz_default_privs_probe (id int);
select table_privs_are('public', 'zz_default_privs_probe', 'anon', array[]::text[], 'new tables grant nothing to anon');
select table_privs_are('public', 'zz_default_privs_probe', 'authenticated', array[]::text[], 'new tables grant nothing to authenticated');

select * from finish();
rollback;
