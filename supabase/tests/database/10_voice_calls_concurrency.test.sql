-- reserve_voice_call against other transactions, each on its own connection.
-- The rows these tests race on have to be committed for the other connections to
-- see them, so they are made and removed over a separate connection.
begin;
select plan(7);

create extension if not exists dblink with schema extensions;

-- The connections log in with a password over the server's own network address:
-- Postgres only lets dblink use a password-checked login.
create function pg_temp.connect(name text) returns void language sql as $$
  select extensions.dblink_connect(name, format(
    'host=%s port=%s dbname=%s user=postgres password=postgres',
    host(inet_server_addr()), current_setting('port'), current_database()
  ));
$$;

-- True once the backend is waiting for a lock; false if it doesn't within 5 s.
create function pg_temp.waits_for_lock(backend integer) returns boolean language plpgsql as $$
begin
  for i in 1 .. 100 loop
    if exists (select 1 from pg_locks where pid = backend and not granted) then
      return true;
    end if;
    perform pg_sleep(0.05);
  end loop;
  return false;
end;
$$;

-- How an async query on a connection ended: 'OK', or its error message.
create function pg_temp.outcome(name text) returns text language plpgsql as $$
begin
  perform * from extensions.dblink_get_result(name, false) as t(status text);
  perform * from extensions.dblink_get_result(name, false) as t(status text);
  return extensions.dblink_error_message(name);
end;
$$;

select pg_temp.connect('setup');
select pg_temp.connect('reserve');
select pg_temp.connect('other');
create temporary table other_pid on commit drop as
  select pid from extensions.dblink('other', 'select pg_backend_pid()') as t(pid integer);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id in ('f1f1f1f1-0000-0000-0000-000000000001', 'f2f2f2f2-0000-0000-0000-000000000002');
  insert into auth.users (id, email) values
    ('f1f1f1f1-0000-0000-0000-000000000001', 'fay@mail.utoronto.ca'),
    ('f2f2f2f2-0000-0000-0000-000000000002', 'gus@mail.utoronto.ca');
  insert into public.interview_sessions (id, user_id, track_id) values
    ('f1000000-0000-0000-0000-000000000001', 'f1f1f1f1-0000-0000-0000-000000000001', (select id from public.tracks where slug = 'mixed')),
    ('f2000000-0000-0000-0000-000000000001', 'f2f2f2f2-0000-0000-0000-000000000002', (select id from public.tracks where slug = 'mixed'));
$$);

-- A student is deleted while a reservation holds their interview ----------------

-- The reservation has locked the interview (its first step after the advisory
-- lock) when the deletion starts. The deletion locks the student's row, and its
-- cascade waits on the interview.
select extensions.dblink_exec('reserve', 'begin');
select * from extensions.dblink('reserve', $$
  select 1 from public.interview_sessions where id = 'f1000000-0000-0000-0000-000000000001' for share
$$) as t(locked integer);
select extensions.dblink_send_query('other', $$
  delete from auth.users where id = 'f1f1f1f1-0000-0000-0000-000000000001'
$$);
select ok(
  pg_temp.waits_for_lock((select pid from other_pid)),
  'the deletion waits for the interview the reservation holds'
);
-- Recording the call must not wait on the student's row in turn: that would be a
-- deadlock, and Postgres would abort one side.
select isnt(
  (select call_id from extensions.dblink('reserve', $$
     select call_id from public.reserve_voice_call(
       'f1000000-0000-0000-0000-000000000001', 'f1f1f1f1-0000-0000-0000-000000000001', 2, 3)
   $$) as t(call_id bigint)),
  null, 'the reservation records its call while the student is being deleted'
);
select extensions.dblink_exec('reserve', 'commit');
select is(pg_temp.outcome('other'), 'OK', 'then the deletion finishes, with no deadlock');
select is(
  (select n from extensions.dblink('setup', $$
     select count(*)::int from public.voice_calls where user_id = 'f1f1f1f1-0000-0000-0000-000000000001'
   $$) as t(n integer)),
  0, 'and takes the student''s new call with them'
);

-- An interview finishes while a reservation holds it ----------------------------

select extensions.dblink_exec('reserve', 'begin');
select * from extensions.dblink('reserve', $$
  select call_id from public.reserve_voice_call(
    'f2000000-0000-0000-0000-000000000001', 'f2f2f2f2-0000-0000-0000-000000000002', 2, 3)
$$) as t(call_id bigint);
select extensions.dblink_send_query('other', $$
  update public.interview_sessions set status = 'completed', ended_at = now()
  where id = 'f2000000-0000-0000-0000-000000000001'
$$);
select ok(
  pg_temp.waits_for_lock((select pid from other_pid)),
  'finishing the interview waits for the reservation'
);
select extensions.dblink_exec('reserve', 'commit');
select is(pg_temp.outcome('other'), 'OK', 'then the interview finishes');
select throws_ok(
  $$select * from extensions.dblink('reserve', $q$
      select call_id from public.reserve_voice_call(
        'f2000000-0000-0000-0000-000000000001', 'f2f2f2f2-0000-0000-0000-000000000002', 2, 3)
    $q$) as t(call_id bigint)$$,
  '55000', null, 'and a reservation after that is refused'
);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id in ('f1f1f1f1-0000-0000-0000-000000000001', 'f2f2f2f2-0000-0000-0000-000000000002')
$$);
select extensions.dblink_disconnect('setup');
select extensions.dblink_disconnect('reserve');
select extensions.dblink_disconnect('other');

select * from finish();
rollback;
