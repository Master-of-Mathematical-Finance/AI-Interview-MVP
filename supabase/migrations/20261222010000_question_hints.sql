-- Hints given during an interview (issue #185): one row per hint generated for a
-- student, so asking again returns the same hint and generations can be capped.
-- `hint` is null until OpenAI has written it; a generation that failed stays null
-- and still counts towards the cap.
-- Only the backend's privileged connection uses it: RLS on, no policies, no grants.
create table public.question_hints (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  session_id uuid not null references public.interview_sessions (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  hint text check (hint <> ''),
  requested_at timestamptz not null default clock_timestamp()
);

-- One hint per question of a session, however many were requested at once.
create unique index question_hints_written_idx
  on public.question_hints (session_id, question_id) where hint is not null;
-- A student's generations in the last hour.
create index question_hints_user_idx on public.question_hints (user_id, requested_at);
-- Foreign keys whose rows cascade here.
create index question_hints_session_idx on public.question_hints (session_id);
create index question_hints_question_idx on public.question_hints (question_id);

alter table public.question_hints enable row level security;
revoke all on public.question_hints from anon, authenticated;
