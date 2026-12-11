-- Superday initial schema: profiles, tracks, questions, interview sessions,
-- transcript turns and feedback. See docs/architecture.md.
--
-- Access model:
--   * anon: no access.
--   * authenticated: reads tracks and questions; reads and writes only their own
--     profile, sessions and turns; reads only their own feedback.
--   * The FastAPI backend writes feedback and curated content with a privileged
--     connection that bypasses RLS.

-- Types --------------------------------------------------------------------

create type public.session_mode as enum ('voice', 'text');
create type public.session_status as enum ('active', 'completed', 'scored', 'failed');
create type public.turn_speaker as enum ('interviewer', 'candidate');

-- Tables -------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  program_year smallint check (program_year between 1 and 2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.tracks (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  kind text not null check (kind in ('role', 'firm')),
  description text,
  created_at timestamptz not null default now()
);

create table public.questions (
  id uuid primary key default gen_random_uuid(),
  topic text not null,
  difficulty smallint not null check (difficulty between 1 and 5),
  prompt text not null,
  reference_answer text,
  rubric jsonb not null default '[]'::jsonb,
  -- true for sample content that must be replaced by vetted questions
  is_placeholder boolean not null default false,
  created_at timestamptz not null default now()
);

create index questions_topic_difficulty_idx on public.questions (topic, difficulty);

create table public.track_questions (
  track_id uuid not null references public.tracks (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  position integer not null default 0,
  primary key (track_id, question_id)
);

create index track_questions_question_idx on public.track_questions (question_id);

create table public.interview_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  track_id uuid not null references public.tracks (id),
  mode public.session_mode not null default 'voice',
  status public.session_status not null default 'active',
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create index interview_sessions_user_started_idx
  on public.interview_sessions (user_id, started_at desc);

create table public.session_turns (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.interview_sessions (id) on delete cascade,
  speaker public.turn_speaker not null,
  content text not null,
  question_id uuid references public.questions (id),
  created_at timestamptz not null default now()
);

create index session_turns_session_idx on public.session_turns (session_id, id);

create table public.feedback (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references public.interview_sessions (id) on delete cascade,
  overall_score numeric(4, 2) check (overall_score between 0 and 10),
  question_scores jsonb not null default '[]'::jsonb,
  summary text,
  next_steps jsonb not null default '[]'::jsonb,
  model text,
  created_at timestamptz not null default now()
);

-- Profile for every new auth user --------------------------------------------

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, new.raw_user_meta_data ->> 'display_name');
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Row-level security ---------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.tracks enable row level security;
alter table public.questions enable row level security;
alter table public.track_questions enable row level security;
alter table public.interview_sessions enable row level security;
alter table public.session_turns enable row level security;
alter table public.feedback enable row level security;

-- profiles: own row only
create policy "Users read own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "Users update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- curated content: read-only for signed-in users
create policy "Signed-in users read tracks" on public.tracks
  for select to authenticated using (true);
create policy "Signed-in users read questions" on public.questions
  for select to authenticated using (true);
create policy "Signed-in users read track questions" on public.track_questions
  for select to authenticated using (true);

-- sessions: own rows only
create policy "Users read own sessions" on public.interview_sessions
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Users start own sessions" on public.interview_sessions
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Users update own sessions" on public.interview_sessions
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- turns: only within the user's own sessions
create policy "Users read own turns" on public.session_turns
  for select to authenticated using (
    exists (
      select 1 from public.interview_sessions s
      where s.id = session_id and s.user_id = (select auth.uid())
    )
  );
create policy "Users add turns to own sessions" on public.session_turns
  for insert to authenticated with check (
    exists (
      select 1 from public.interview_sessions s
      where s.id = session_id and s.user_id = (select auth.uid())
    )
  );

-- feedback: read own; written only by the backend
create policy "Users read own feedback" on public.feedback
  for select to authenticated using (
    exists (
      select 1 from public.interview_sessions s
      where s.id = session_id and s.user_id = (select auth.uid())
    )
  );

-- Privileges -----------------------------------------------------------------
-- Supabase grants broad table privileges to anon and authenticated by default;
-- narrow them so RLS is not the only line of defence.

revoke all on public.profiles, public.tracks, public.questions, public.track_questions,
  public.interview_sessions, public.session_turns, public.feedback from anon;

revoke insert, update, delete, truncate on public.tracks, public.questions,
  public.track_questions, public.feedback from authenticated;
revoke delete, truncate on public.profiles, public.interview_sessions,
  public.session_turns from authenticated;
revoke insert on public.profiles from authenticated;
revoke update on public.session_turns from authenticated;
