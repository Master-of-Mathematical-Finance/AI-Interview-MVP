-- Two requests race for a student's last attempt, each on its own connection
-- (issue #148). The rows have to be committed for the other connections to see
-- them, so they are made and removed over a separate connection.
begin;
select plan(3);

create extension if not exists dblink with schema extensions;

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
create temporary table second_pid on commit drop as
  select pid from extensions.dblink('second', 'select pg_backend_pid()') as t(pid integer);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id = 'acacacac-0000-0000-0000-000000000001';
  insert into auth.users (id, email) values ('acacacac-0000-0000-0000-000000000001', 'race-cal@mail.utoronto.ca')
$$);

select extensions.dblink_exec('first', 'begin');
select * from extensions.dblink('first', $$
  select public.record_voice_call_attempt('acacacac-0000-0000-0000-000000000001', 1)
$$) as t(retry_after integer);
select extensions.dblink_send_query('second', $$
  select public.record_voice_call_attempt('acacacac-0000-0000-0000-000000000001', 1)
$$);
select ok(
  pg_temp.waits_for_lock((select pid from second_pid)),
  'a second request for the student waits for the first'
);
select extensions.dblink_exec('first', 'commit');
select ok(
  (select retry_after from extensions.dblink_get_result('second') as t(retry_after integer)) > 0,
  'then sees the first attempt and is refused, with a retry time'
);
select * from extensions.dblink_get_result('second') as t(retry_after integer);
select is(
  (select n from extensions.dblink('setup', $$
     select count(*)::int from public.voice_call_attempts where user_id = 'acacacac-0000-0000-0000-000000000001'
   $$) as t(n integer)),
  1, 'so the student has exactly one attempt'
);

select extensions.dblink_exec('setup', $$
  delete from auth.users where id = 'acacacac-0000-0000-0000-000000000001'
$$);
select extensions.dblink_disconnect('setup');
select extensions.dblink_disconnect('first');
select extensions.dblink_disconnect('second');

select * from finish();
rollback;
