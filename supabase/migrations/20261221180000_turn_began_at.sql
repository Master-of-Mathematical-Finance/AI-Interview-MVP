-- When each transcript turn began (issue #110).
--
-- A voice call can report a spoken turn's start after a typed answer that came
-- later has already been saved, so save order can reverse the two parts of an
-- answer. The client sends when each turn began (milliseconds since the epoch);
-- readers order an attempt's turns by it. Rows without it (older sessions,
-- clients that don't send it) keep their save order.
alter table public.session_turns add column began_at bigint;

comment on column public.session_turns.began_at is
  'Client time the turn began, in ms since the epoch. Orders an attempt''s turns '
  'on read; null keeps save order.';
