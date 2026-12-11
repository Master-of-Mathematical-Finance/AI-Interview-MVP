-- Focused drills: the questions a session covers, when the student chose them.
-- Sessions without rows here use their track's default question set.

create table public.session_questions (
  session_id uuid not null references public.interview_sessions (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  position integer not null default 0,
  primary key (session_id, question_id)
);

create index session_questions_question_idx on public.session_questions (question_id);

alter table public.session_questions enable row level security;

-- Read only the questions of your own sessions; the backend writes them.
create policy "Users read own session questions" on public.session_questions
  for select to authenticated using (
    exists (
      select 1 from public.interview_sessions s
      where s.id = session_id and s.user_id = (select auth.uid())
    )
  );

revoke all on public.session_questions from anon;
revoke insert, update, delete, truncate on public.session_questions from authenticated;
