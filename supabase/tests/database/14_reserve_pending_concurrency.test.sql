-- reserve_pending_voice_call against itself (issue #114), each call on its own
-- connection: two reservations for one student, on two of their interviews,
-- are serialized by the student's lock. The second waits for the first, blocked
-- by its connection, until it commits, then counts its pending call.
begin;
select plan(4);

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

select pg_temp.connect('setup');
select pg_temp.connect('first');
select pg_temp.connect('second');
-- The scheduled pruner would race the fixtures: hold it off with its own lock.
select extensions.dblink_exec('setup', $$
  do $d$ begin perform pg_advisory_lock(hashtext('public.prune_voice_calls'), 0); end $d$
$$);
create temporary table second_pid on commit drop as
  select pid from extensions.dblink('second', 'select pg_backend_pid()') as t(pid integer);
create temporary table first_pid on commit drop as
  select pid from extensions.dblink('first', 'select pg_backend_pid()') as t(pid integer);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id = 'f6f6f6f6-0000-0000-0000-000000000006';
  insert into auth.users (id, email) values ('f6f6f6f6-0000-0000-0000-000000000006', 'kim@mail.utoronto.ca');
  insert into public.interview_sessions (id, user_id, track_id) values
    ('f6000000-0000-0000-0000-000000000001', 'f6f6f6f6-0000-0000-0000-000000000006', (select id from public.tracks where slug = 'mixed')),
    ('f6000000-0000-0000-0000-000000000002', 'f6f6f6f6-0000-0000-0000-000000000006', (select id from public.tracks where slug = 'mixed'));
$$);

-- The first reservation is made, its transaction still open.
select extensions.dblink_exec('first', 'begin');
select isnt(
  (select call_id from extensions.dblink('first', $$
     select call_id from public.reserve_pending_voice_call(
       'f6000000-0000-0000-0000-000000000001', 'f6f6f6f6-0000-0000-0000-000000000006', 1, 5)
   $$) as t(call_id bigint)),
  null, 'the first reservation is made'
);
-- A competing one for the same student on their other interview, at a student
-- cap of one (an interview-scoped lock wouldn't make it wait). Bounded: a regression
-- that leaves it blocked fails the test instead of hanging it.
select extensions.dblink_exec('second', 'set statement_timeout = ''15s''');
select extensions.dblink_send_query('second', $$
  select call_id, retry_after from public.reserve_pending_voice_call(
    'f6000000-0000-0000-0000-000000000002', 'f6f6f6f6-0000-0000-0000-000000000006', 5, 1)
$$);
select ok(
  pg_temp.waits_for_lock((select pid from second_pid))
    and (select pid from first_pid) = any(pg_blocking_pids((select pid from second_pid))),
  'the competing reservation waits, blocked by the first''s open transaction'
);
create temporary table bracket on commit drop as select clock_timestamp() as before_commit;
select extensions.dblink_exec('first', 'commit');
-- A remote error (a timeout, say) gives no row rather than aborting: the
-- assertions below fail and the clean-up still runs.
create temporary table competing on commit drop as
  select * from extensions.dblink_get_result('second', false) as t(call_id bigint, retry_after integer);
alter table bracket add column after_result timestamptz;
update bracket set after_result = clock_timestamp();
create temporary table first_call on commit drop as
  select * from extensions.dblink('setup', $$
    select pending_until from public.voice_calls where user_id = 'f6f6f6f6-0000-0000-0000-000000000006'
    order by id limit 1
  $$) as t(pending_until timestamptz);
select is(
  (select row(count(*), count(call_id))::text from competing),
  '(1,0)', 'then it counts the first''s pending call and is refused'
);
-- The retry is computed between the commit and the result: it counts down to
-- the first call's lapse from some moment in that span (rounded up).
select ok(
  (select c.retry_after between floor(extract(epoch from f.pending_until - b.after_result))
                            and ceil(extract(epoch from f.pending_until - b.before_commit)) + 1
   from competing c, first_call f, bracket b),
  'with a retry when that pending call lapses'
);
select * from extensions.dblink_get_result('second', false) as t(call_id bigint, retry_after integer);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id = 'f6f6f6f6-0000-0000-0000-000000000006';
  do $d$ begin perform pg_advisory_unlock(hashtext('public.prune_voice_calls'), 0); end $d$
$$);
select extensions.dblink_disconnect('setup');
select extensions.dblink_disconnect('first');
select extensions.dblink_disconnect('second');

select * from finish();
rollback;
