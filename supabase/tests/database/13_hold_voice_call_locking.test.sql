-- hold_voice_call against other transactions (issue #112), each on its own
-- connection: a hold waits for the student's lock, then judges the reservation
-- as it is by then. A reservation that lapsed while the hold waited can't be
-- held (its slot may have gone to another call); one still live when the lock
-- comes free is.
begin;
select plan(5);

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

-- The result of the hold sent on `name`, once it is done.
create function pg_temp.held(name text) returns boolean language plpgsql as $$
declare
  result boolean;
begin
  select t.held into result from extensions.dblink_get_result(name) as t(held boolean);
  perform * from extensions.dblink_get_result(name) as t(held boolean);
  return result;
end;
$$;

select pg_temp.connect('setup');
select pg_temp.connect('hold');
select pg_temp.connect('lock');
-- The scheduled pruner would race the fixtures: hold it off with its own lock.
select extensions.dblink_exec('setup', $$
  do $d$ begin perform pg_advisory_lock(hashtext('public.prune_voice_calls'), 0); end $d$
$$);
create temporary table hold_pid on commit drop as
  select pid from extensions.dblink('hold', 'select pg_backend_pid()') as t(pid integer);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id = 'f5f5f5f5-0000-0000-0000-000000000005';
  insert into auth.users (id, email) values ('f5f5f5f5-0000-0000-0000-000000000005', 'jo@mail.utoronto.ca');
  insert into public.interview_sessions (id, user_id, track_id) values
    ('f5000000-0000-0000-0000-000000000001', 'f5f5f5f5-0000-0000-0000-000000000005', (select id from public.tracks where slug = 'mixed'));
$$);

-- A live reservation (its whole window ahead).
create temporary table lapsing on commit drop as
  select call_id from extensions.dblink('setup', $$
    select call_id from public.reserve_pending_voice_call(
      'f5000000-0000-0000-0000-000000000001', 'f5f5f5f5-0000-0000-0000-000000000005', 1, 5)
  $$) as t(call_id bigint);

-- Another transaction has the student's lock (a reservation under way).
select extensions.dblink_exec('lock', 'begin');
select * from extensions.dblink('lock', $$
  select pg_advisory_xact_lock(hashtextextended('voice_calls:f5f5f5f5-0000-0000-0000-000000000005', 0))::text
$$) as t(locked text);
select extensions.dblink_send_query('hold', format('select public.hold_voice_call(%s)', (select call_id from lapsing)));
select ok(
  pg_temp.waits_for_lock((select pid from hold_pid)),
  'a hold started while the reservation is live waits for the student''s lock'
);
-- Only now, with the hold already waiting, the reservation lapses.
select extensions.dblink_exec('setup', format(
  'update public.voice_calls set pending_until = clock_timestamp() - interval ''1 second'' where id = %s',
  (select call_id from lapsing)
));
select extensions.dblink_exec('lock', 'commit');
select is(pg_temp.held('hold'), false, 'it lapsed before the lock came free: the hold is refused');
select is(
  (select n from extensions.dblink('setup', format(
     'select count(*)::int from public.voice_calls where id = %s and pending_until is null',
     (select call_id from lapsing)
   )) as t(n integer)),
  0, 'and the lapsed reservation stays uncounted'
);
-- Out of the way, as if pruned: the next reservation has the slot.
select extensions.dblink_exec('setup', format('delete from public.voice_calls where id = %s', (select call_id from lapsing)));

-- The same, but the lock comes free while the reservation is still live.
create temporary table live on commit drop as
  select call_id from extensions.dblink('setup', $$
    select call_id from public.reserve_pending_voice_call(
      'f5000000-0000-0000-0000-000000000001', 'f5f5f5f5-0000-0000-0000-000000000005', 1, 5)
  $$) as t(call_id bigint);
select extensions.dblink_exec('lock', 'begin');
select * from extensions.dblink('lock', $$
  select pg_advisory_xact_lock(hashtextextended('voice_calls:f5f5f5f5-0000-0000-0000-000000000005', 0))::text
$$) as t(locked text);
select extensions.dblink_send_query('hold', format('select public.hold_voice_call(%s)', (select call_id from live)));
select ok(
  pg_temp.waits_for_lock((select pid from hold_pid)),
  'a hold waits for the student''s lock again'
);
select extensions.dblink_exec('lock', 'commit');
select is(pg_temp.held('hold'), true, 'still live when the lock comes free: the hold succeeds');

select extensions.dblink_exec('setup', $$
  delete from auth.users where id = 'f5f5f5f5-0000-0000-0000-000000000005';
  do $d$ begin perform pg_advisory_unlock(hashtext('public.prune_voice_calls'), 0); end $d$
$$);
select extensions.dblink_disconnect('setup');
select extensions.dblink_disconnect('hold');
select extensions.dblink_disconnect('lock');

select * from finish();
rollback;
