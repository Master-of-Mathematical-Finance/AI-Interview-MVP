-- Turns that read back right whatever order they were saved in (issue #96).
--
-- A voice call can learn of a turn late: after the candidate left its question
-- and came back to it. With its attempt stored, the turn reads back with that
-- attempt instead of the one whose marker happened to be saved before it.
-- Rows without one (typed answers, older sessions) keep the old reading: the
-- transcript's order separates attempts.
alter table public.session_turns add column attempt_id uuid;

-- The batches of turns each session has stored, so a save retried after a
-- timeout (which may have landed) is stored once. Only the backend's privileged
-- connection uses it: RLS on, no policies, no grants.
create table public.session_turn_batches (
  session_id uuid not null references public.interview_sessions (id) on delete cascade,
  batch_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (session_id, batch_id)
);

alter table public.session_turn_batches enable row level security;
revoke all on public.session_turn_batches from anon, authenticated;
