-- (issue #194) Marks a hint generation that failed: the student can ask again at once, and it
-- still counts towards their hour from when it was requested.
alter table public.question_hints
  add column failed boolean not null default false,
  add constraint question_hints_failed_has_no_hint check (not (failed and hint is not null));
