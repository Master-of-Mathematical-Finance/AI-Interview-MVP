-- Question markers saved as their own kind of turn (issue #152).
--
-- A question's marker was an interviewer turn whose text is exactly the
-- question, so the interviewer reading the question out word for word looked
-- like a marker too and opened a new attempt. The client now says which a turn
-- is: 'marker' (the app's record that the question was put) or 'line' (anything
-- said). Rows without it (older sessions) keep the text match.
alter table public.session_turns
  add column kind text
  constraint session_turns_kind_check check (kind in ('marker', 'line'));

comment on column public.session_turns.kind is
  'marker: the app''s record that a question was put; line: a spoken or typed turn; '
  'null: saved before turns had a kind (a marker is then recognised by its text).';
