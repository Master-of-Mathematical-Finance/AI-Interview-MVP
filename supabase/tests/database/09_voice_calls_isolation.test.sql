-- reserve_voice_call relies on READ COMMITTED (each statement after its lock sees
-- what earlier reservations committed). Under a snapshot that predates the lock
-- it must refuse rather than count stale rows.
begin transaction isolation level repeatable read;
select plan(2);

insert into auth.users (id, email) values ('ffffffff-ffff-ffff-ffff-ffffffffffff', 'fay@mail.utoronto.ca');
insert into public.interview_sessions (id, user_id, track_id) values
  ('f0000000-0000-0000-0000-000000000001', 'ffffffff-ffff-ffff-ffff-ffffffffffff', (select id from public.tracks where slug = 'mixed'));

select throws_ok(
  $$select * from public.reserve_voice_call('f0000000-0000-0000-0000-000000000001', 'ffffffff-ffff-ffff-ffff-ffffffffffff', 2, 3)$$,
  '0A000', null, 'reserving under REPEATABLE READ is refused'
);
select is((select count(*)::int from public.voice_calls), 0, 'nothing was recorded');

select * from finish();
rollback;
