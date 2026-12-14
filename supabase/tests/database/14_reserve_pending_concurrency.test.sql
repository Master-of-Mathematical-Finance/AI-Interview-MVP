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

-- This run's own student and interviews: fresh ids, so a run never touches
-- another's rows, even one running at the same time.
create temporary table fixture on commit drop as
  select gen_random_uuid() as student, gen_random_uuid() as first_interview,
    gen_random_uuid() as second_interview;
-- Fixtures a run left behind (killed before its clean-up) are cleared once
-- they are an hour old: no run lasts that long, so none in progress is touched.
select extensions.dblink_exec('setup', $$
  delete from auth.users
  where email like 'pgtap-reserve-pending-%@example.test' and created_at < now() - interval '1 hour'
$$);
select extensions.dblink_exec('setup', format($$
  insert into auth.users (id, email, created_at) values (%1$L, %4$L, now());
  insert into public.interview_sessions (id, user_id, track_id) values
    (%2$L, %1$L, (select id from public.tracks where slug = 'mixed')),
    (%3$L, %1$L, (select id from public.tracks where slug = 'mixed'));
$$, student, first_interview, second_interview, 'pgtap-reserve-pending-' || student || '@example.test'))
from fixture;

-- From here to the clean-up, a remote statement that fails gives no row or
-- 'ERROR' (fail_on_error false) rather than stopping the script, so the
-- assertions fail and the clean-up still runs.
-- The first reservation is made, its transaction still open.
select extensions.dblink_exec('first', 'begin', false);
select isnt(
  (select t.call_id from fixture, extensions.dblink('first', format($$
     select call_id from public.reserve_pending_voice_call(%L, %L, 1, 5)
   $$, first_interview, student), false) as t(call_id bigint)),
  null, 'the first reservation is made'
);
-- A competing one for the same student on their other interview, at a student
-- cap of one (an interview-scoped lock wouldn't make it wait). Bounded: a regression
-- that leaves it blocked fails the test instead of hanging it.
select extensions.dblink_exec('second', 'set statement_timeout = ''15s''', false);
select extensions.dblink_send_query('second', format($$
  select call_id, retry_after from public.reserve_pending_voice_call(%L, %L, 5, 1)
$$, second_interview, student))
from fixture;
select ok(
  pg_temp.waits_for_lock((select pid from second_pid))
    and (select pid from first_pid) = any(pg_blocking_pids((select pid from second_pid))),
  'the competing reservation waits, blocked by the first''s open transaction'
);
create temporary table bracket on commit drop as select clock_timestamp() as before_commit;
select extensions.dblink_exec('first', 'commit', false);
create temporary table competing on commit drop as
  select * from extensions.dblink_get_result('second', false) as t(call_id bigint, retry_after integer);
alter table bracket add column after_result timestamptz;
update bracket set after_result = clock_timestamp();
create temporary table first_call on commit drop as
  select t.* from fixture, extensions.dblink('setup', format($$
    select pending_until from public.voice_calls where user_id = %L order by id limit 1
  $$, student), false) as t(pending_until timestamptz);
select is(
  (select row(count(*), count(call_id))::text from competing),
  '(1,0)', 'then it counts the first''s pending call and is refused'
);
-- The retry is computed between the commit and the result: it counts down to
-- the first call's lapse from some moment in that span, rounded up, so it lies
-- between the counts from the span's two ends, each rounded up.
select ok(
  (select c.retry_after > 0
      and c.retry_after between ceil(extract(epoch from f.pending_until - b.after_result))
                            and ceil(extract(epoch from f.pending_until - b.before_commit))
   from competing c, first_call f, bracket b),
  'with a retry when that pending call lapses'
);
select * from extensions.dblink_get_result('second', false) as t(call_id bigint, retry_after integer);

-- Clean-up: the fixtures were committed, so they are deleted here.
select extensions.dblink_exec('setup', format($$
  delete from auth.users where id = %L;
  do $d$ begin perform pg_advisory_unlock(hashtext('public.prune_voice_calls'), 0); end $d$
$$, student))
from fixture;
select extensions.dblink_disconnect('setup');
select extensions.dblink_disconnect('first');
select extensions.dblink_disconnect('second');

select * from finish();
rollback;
