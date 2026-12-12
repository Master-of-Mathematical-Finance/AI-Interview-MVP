-- Per-student data the Superday UI prototype kept in localStorage (issue #53):
-- solved and saved questions, "Add a question" submissions, and the student's cohort.
-- Students read their own rows through the Data API; the backend does every write.

-- Cohort (e.g. "MMF ’27"), set at sign-up -------------------------------------

alter table public.profiles add column cohort text check (char_length(cohort) <= 40);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name, cohort)
  values (
    new.id,
    left(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), 80),
    left(nullif(trim(new.raw_user_meta_data ->> 'cohort'), ''), 40)
  );
  return new;
end;
$$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Solved / saved questions ---------------------------------------------------

create table public.question_marks (
  user_id uuid not null references auth.users (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  solved_at timestamptz,
  saved_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, question_id)
);

create index question_marks_question_idx on public.question_marks (question_id);

alter table public.question_marks enable row level security;

create policy "Users read own question marks" on public.question_marks
  for select to authenticated using (user_id = (select auth.uid()));

grant select on public.question_marks to authenticated;

-- "Add a question" submissions, reviewed before they join the bank --------------

create table public.question_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  prompt text not null check (char_length(prompt) between 1 and 5000),
  topic text not null check (char_length(topic) between 1 and 40),
  firm text not null check (char_length(firm) between 1 and 200),
  role text check (char_length(role) <= 200),
  round text check (char_length(round) <= 100),
  difficulty text check (difficulty in ('easy', 'medium', 'hard')),
  solution text check (char_length(solution) <= 10000),
  follow_ups jsonb not null default '[]'::jsonb,
  year_asked smallint check (year_asked between 2000 and 2100),
  cohort text check (char_length(cohort) <= 40),
  anonymous boolean not null default true,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  created_at timestamptz not null default now()
);

create index question_submissions_user_idx on public.question_submissions (user_id, created_at desc);

alter table public.question_submissions enable row level security;

create policy "Users read own submissions" on public.question_submissions
  for select to authenticated using (user_id = (select auth.uid()));

grant select on public.question_submissions to authenticated;
