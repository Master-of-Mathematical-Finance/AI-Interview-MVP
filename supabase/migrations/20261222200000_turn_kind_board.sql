-- What the interviewer puts on the board, as two more kinds of turn (issue #216).
--
-- A hint or a key point is shown on screen while the interviewer speaks, and
-- is kept with its question and attempt to be reviewed later. It only adds
-- values, so every stored row still passes.
alter table public.session_turns
  drop constraint session_turns_kind_check,
  add constraint session_turns_kind_check
    check (kind in ('marker', 'line', 'explained', 'hint', 'point'));

comment on column public.session_turns.kind is
  'marker: the app''s record that a question was put; line: a spoken or typed turn; '
  'explained: the interviewer started explaining the answer, on that question and attempt; '
  'hint, point: a hint or a key point the interviewer put on the board, on that question and attempt; '
  'null: saved before turns had a kind (a marker is then recognised by its text).';
