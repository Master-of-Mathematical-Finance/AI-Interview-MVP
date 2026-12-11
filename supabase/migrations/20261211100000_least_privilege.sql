-- Least privilege for the Data API (Supabase advisors + agent-skills review, issue #45).
--
-- The frontend uses Supabase only for sign-in. Every read and write of app data
-- goes through the FastAPI backend's privileged connection, so students need no
-- write access through the Data API. They keep SELECT on their own rows (RLS) as
-- defence in depth, and nothing else.

-- Writes only the backend should make: drop the policies and the privileges.
drop policy "Users start own sessions" on public.interview_sessions;
drop policy "Users update own sessions" on public.interview_sessions;
drop policy "Users add turns to own sessions" on public.session_turns;
drop policy "Users update own profile" on public.profiles;

revoke all on public.profiles, public.tracks, public.questions, public.track_questions,
  public.interview_sessions, public.session_turns, public.feedback, public.session_questions
  from anon, authenticated;
grant select on public.profiles, public.tracks, public.questions, public.track_questions,
  public.interview_sessions, public.session_turns, public.feedback, public.session_questions
  to authenticated;

-- The profile trigger runs as a trigger only; it must not be an RPC endpoint
-- (advisor lints 0028/0029). Triggers don't need EXECUTE to fire.
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Cover the remaining foreign keys (advisor lint 0001).
create index interview_sessions_track_idx on public.interview_sessions (track_id);
create index session_turns_question_idx on public.session_turns (question_id);

-- New tables, sequences and functions in public are not exposed by default;
-- grant access explicitly in the migration that creates them.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;
