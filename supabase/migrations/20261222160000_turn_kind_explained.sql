-- When the interviewer explains an answer, as its own kind of turn (issue #205).
--
-- Whether the student had help was read from the transcript's wording, which
-- can't always tell. The client now records it: an 'explained' turn, with its
-- question and attempt, where the explanation starts. It only adds a value, so
-- every stored row still passes.
alter table public.session_turns
  drop constraint session_turns_kind_check,
  add constraint session_turns_kind_check check (kind in ('marker', 'line', 'explained'));

comment on column public.session_turns.kind is
  'marker: the app''s record that a question was put; line: a spoken or typed turn; '
  'explained: the interviewer started explaining the answer, on that question and attempt; '
  'null: saved before turns had a kind (a marker is then recognised by its text).';
