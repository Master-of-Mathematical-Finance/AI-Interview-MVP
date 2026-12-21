-- reserve_voice_call against other transactions, each on its own connection.
-- The rows these tests race on have to be committed for the other connections to
-- see them, so they are made and removed over a separate connection.
begin;
select plan(24);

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
-- The scheduled pruner would race the fixtures: hold it off with its own lock.
-- A session lock, so nothing about the job changes, and it goes away with the
-- connection however the run ends.
select extensions.dblink_exec('setup', $$
  do $d$ begin perform pg_advisory_lock(hashtext('public.prune_voice_calls'), 0); end $d$
$$);
create temporary table other_pid on commit drop as
  select pid from extensions.dblink('other', 'select pg_backend_pid()') as t(pid integer);
create temporary table reserve_pid on commit drop as
  select pid from extensions.dblink('reserve', 'select pg_backend_pid()') as t(pid integer);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id in ('f1f1f1f1-0000-0000-0000-000000000001', 'f2f2f2f2-0000-0000-0000-000000000002',
    'f3f3f3f3-0000-0000-0000-000000000003', 'f4f4f4f4-0000-0000-0000-000000000004');
  insert into auth.users (id, email) values
    ('f1f1f1f1-0000-0000-0000-000000000001', 'fay@mail.utoronto.ca'),
    ('f2f2f2f2-0000-0000-0000-000000000002', 'gus@mail.utoronto.ca'),
    ('f3f3f3f3-0000-0000-0000-000000000003', 'hal@mail.utoronto.ca'),
    ('f4f4f4f4-0000-0000-0000-000000000004', 'ivy@mail.utoronto.ca');
  insert into public.interview_sessions (id, user_id, track_id) values
    ('f1000000-0000-0000-0000-000000000001', 'f1f1f1f1-0000-0000-0000-000000000001', (select id from public.tracks where slug = 'mixed')),
    ('f2000000-0000-0000-0000-000000000001', 'f2f2f2f2-0000-0000-0000-000000000002', (select id from public.tracks where slug = 'mixed')),
    ('f3000000-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000003', (select id from public.tracks where slug = 'mixed')),
    ('f4000000-0000-0000-0000-000000000001', 'f4f4f4f4-0000-0000-0000-000000000004', (select id from public.tracks where slug = 'mixed')),
    ('f4000000-0000-0000-0000-000000000002', 'f4f4f4f4-0000-0000-0000-000000000004', (select id from public.tracks where slug = 'mixed'));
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

-- Two reservations race for a student's last slot ------------------------------

-- Two different interviews of one student, each under its own cap; the student
-- cap (1) is what they compete for.
select * from extensions.dblink('reserve', 'begin') as t(status text);
select isnt(
  (select call_id from extensions.dblink('reserve', $$
     select call_id from public.reserve_voice_call(
       'f4000000-0000-0000-0000-000000000001', 'f4f4f4f4-0000-0000-0000-000000000004', 5, 1)
   $$) as t(call_id bigint)),
  null, 'the first reservation takes the student''s last slot'
);
select extensions.dblink_send_query('other', $$
  select call_id, retry_after from public.reserve_voice_call(
    'f4000000-0000-0000-0000-000000000002', 'f4f4f4f4-0000-0000-0000-000000000004', 5, 1)
$$);
select ok(
  pg_temp.waits_for_lock((select pid from other_pid)),
  'a reservation for another of their interviews waits for the first'
);
select extensions.dblink_exec('reserve', 'commit');
create temporary table loser on commit drop as
  select * from extensions.dblink_get_result('other') as t(call_id bigint, retry_after integer);
select * from extensions.dblink_get_result('other') as t(call_id bigint, retry_after integer);
select results_eq(
  'select call_id is null, retry_after > 0 from loser',
  $$values (true, true)$$,
  'then sees the first call and is refused, with one row and a retry time'
);
select is(
  (select n from extensions.dblink('setup', $$
     select count(*)::int from public.voice_calls where user_id = 'f4f4f4f4-0000-0000-0000-000000000004'
   $$) as t(n integer)),
  1, 'so the student has exactly one call'
);

-- A reservation never waits on a call another transaction holds -------------------

-- True once the async query on the connection has finished without its backend
-- ever waiting for a lock; false as soon as it waits (or after 5 s).
create function pg_temp.finishes_without_waiting(name text, backend integer) returns boolean language plpgsql as $$
begin
  for i in 1 .. 100 loop
    if extensions.dblink_is_busy(name) = 0 then
      return true;
    end if;
    if exists (select 1 from pg_locks where pid = backend and not granted) then
      return false;
    end if;
    perform pg_sleep(0.05);
  end loop;
  return false;
end;
$$;

-- Deadlock order: a transaction deletes one of the student's interviews (which
-- locks its expired call through the cascade), then finishes the other one. A
-- reservation for that other interview, holding it FOR SHARE, must not wait in
-- its cleanup for the deleted interview's call, or each would wait for the other.
select extensions.dblink_exec('setup', $$
  insert into public.voice_calls (session_id, user_id, started_at) values
    ('f4000000-0000-0000-0000-000000000002', 'f4f4f4f4-0000-0000-0000-000000000004', clock_timestamp() - interval '2 hours')
$$);
select extensions.dblink_exec('other', 'begin');
select extensions.dblink_exec('other', $$
  delete from public.interview_sessions where id = 'f4000000-0000-0000-0000-000000000002'
$$);
select extensions.dblink_send_query('reserve', $$
  select call_id from public.reserve_voice_call(
    'f4000000-0000-0000-0000-000000000001', 'f4f4f4f4-0000-0000-0000-000000000004', 10, 10)
$$);
select ok(
  pg_temp.finishes_without_waiting('reserve', (select pid from reserve_pid)),
  'the reservation skips the expired call the deleting transaction holds instead of waiting'
);
-- Had it waited, the call would never return: end the other transaction so it
-- does, and the tests below fail instead of hanging.
select extensions.dblink_exec('other', 'rollback') where extensions.dblink_is_busy('reserve') = 1;
select isnt(
  (select call_id from extensions.dblink_get_result('reserve') as t(call_id bigint)),
  null, 'and takes its call'
);
select * from extensions.dblink_get_result('reserve') as t(call_id bigint);
select lives_ok(
  $$select extensions.dblink_exec('other', $q$
      update public.interview_sessions set status = 'completed' where id = 'f4000000-0000-0000-0000-000000000001';
      commit
    $q$)$$,
  'the other transaction then finishes the interview and commits'
);

-- The same holds for a call the pruner holds: the reservation leaves it to the
-- pruner, which deletes it before it commits. The setup connection holds the
-- pruner's lock, so it plays the pruner.
select extensions.dblink_exec('setup', $$
  insert into public.voice_calls (session_id, user_id, started_at) values
    ('f3000000-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000003', clock_timestamp() - interval '2 hours')
$$);
select extensions.dblink_exec('setup', 'begin');
select * from extensions.dblink('setup', $$
  select 1 from public.voice_calls where user_id = 'f3f3f3f3-0000-0000-0000-000000000003' for update
$$) as t(locked integer);
select extensions.dblink_send_query('reserve', $$
  select call_id from public.reserve_voice_call(
    'f3000000-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000003', 1, 10)
$$);
select ok(
  pg_temp.finishes_without_waiting('reserve', (select pid from reserve_pid)),
  'the reservation doesn''t wait on an expired call the pruner holds'
);
-- Had it waited, the call would never return: end the pruner's transaction so
-- it does, and the tests below fail instead of hanging.
select extensions.dblink_exec('setup', 'rollback') where extensions.dblink_is_busy('reserve') = 1;
select isnt(
  (select call_id from extensions.dblink_get_result('reserve') as t(call_id bigint)),
  null, 'an expired call doesn''t count, held or not'
);
select * from extensions.dblink_get_result('reserve') as t(call_id bigint);
select is(
  (select n from extensions.dblink('setup', 'select public.prune_voice_calls(100)') as t(n integer)),
  1, 'the pruner deletes the call the reservation left'
);
select extensions.dblink_exec('setup', 'commit');
select extensions.dblink_exec('setup', $$
  delete from public.voice_calls where user_id = 'f3f3f3f3-0000-0000-0000-000000000003'
$$);

-- A call leaves the hour while a reservation waits ------------------------------

-- The student has one call that leaves the hour five seconds from now (cap 1).
-- Another transaction holds the interview (as finishing it would), so the
-- reservation waits for it. Meanwhile the call leaves the hour. The reservation
-- may then take the slot, but only dated after the call it replaces left the hour.
create function pg_temp.wait_until(t timestamptz) returns void language plpgsql as $$
begin
  while clock_timestamp() <= t loop
    perform pg_sleep(0.05);
  end loop;
end;
$$;
create temporary table expiring on commit drop as
  select * from extensions.dblink('setup', $$
    insert into public.voice_calls (session_id, user_id, started_at) values
      ('f3000000-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000003', clock_timestamp() - interval '1 hour' + interval '5 seconds')
    returning id, started_at
  $$) as t(id bigint, started_at timestamptz);
select extensions.dblink_exec('other', 'begin');
select * from extensions.dblink('other', $$
  select 1 from public.interview_sessions where id = 'f3000000-0000-0000-0000-000000000001' for no key update
$$) as t(locked integer);
select extensions.dblink_send_query('reserve', $$
  select call_id from public.reserve_voice_call(
    'f3000000-0000-0000-0000-000000000001', 'f3f3f3f3-0000-0000-0000-000000000003', 1, 10)
$$);
select ok(
  pg_temp.waits_for_lock((select pid from reserve_pid))
    and clock_timestamp() < (select started_at from expiring) + interval '1 hour',
  'the reservation waits for the interview while the call is still inside the hour'
);
select pg_temp.wait_until((select started_at from expiring) + interval '1 hour');
-- The setup connection holds the pruner's lock, so it plays the pruner: once the
-- call has left the hour, and while the interview is still held, it prunes it.
-- It prunes every user's expired calls, so look for this one, not at the count.
select * from extensions.dblink('setup', 'select public.prune_voice_calls(100)') as t(n integer);
select is(
  (select n from extensions.dblink('setup', format(
    'select count(*)::int from public.voice_calls where id = %s', (select id from expiring))) as t(n integer)),
  0, 'the pruner deletes the call once it has left the hour, while the reservation still waits'
);
select extensions.dblink_exec('other', 'commit');
select isnt(
  (select call_id from extensions.dblink_get_result('reserve') as t(call_id bigint)),
  null, 'the reservation takes the slot the call left'
);
select * from extensions.dblink_get_result('reserve') as t(call_id bigint);
create temporary table replacement on commit drop as
  select * from extensions.dblink('setup', $$
    select started_at from public.voice_calls where user_id = 'f3f3f3f3-0000-0000-0000-000000000003'
  $$) as t(started_at timestamptz);
select is((select count(*)::int from replacement), 1, 'the pruned call is gone: only its replacement is left');
select ok(
  (select max(started_at) from replacement) >= (select started_at from expiring) + interval '1 hour',
  'dated at or after the call left the hour, so the hour never held two calls'
);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id in ('f1f1f1f1-0000-0000-0000-000000000001', 'f2f2f2f2-0000-0000-0000-000000000002',
    'f3f3f3f3-0000-0000-0000-000000000003', 'f4f4f4f4-0000-0000-0000-000000000004')
$$);
-- The pruner's lock holds a prune off until the session lets it go.
select extensions.dblink_send_query('other', 'select public.prune_voice_calls(100)');
select ok(
  pg_temp.waits_for_lock((select pid from other_pid)),
  'a prune waits while another session holds the pruner''s lock'
);
select extensions.dblink_exec('setup', $$
  do $d$ begin perform pg_advisory_unlock(hashtext('public.prune_voice_calls'), 0); end $d$
$$);
select ok(
  (select n from extensions.dblink_get_result('other') as t(n integer)) is not null,
  'and runs once it lets go'
);
select * from extensions.dblink_get_result('other') as t(n integer);
select extensions.dblink_disconnect('setup');
select extensions.dblink_disconnect('reserve');
select extensions.dblink_disconnect('other');

select * from finish();
rollback;
