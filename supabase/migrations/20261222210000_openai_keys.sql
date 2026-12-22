-- Students' own OpenAI keys (issue #230), one row per student, so a key is entered
-- once. The backend encrypts a key before it gets here, with a key that only the
-- backend has: a copy of this table doesn't reveal it. `v1:` names the encryption
-- used, and base64 has no `-`, so a plain key (`sk-...`) written by mistake is refused.
-- Only the backend's privileged connection uses it: RLS on, no policies, no grants.
create table public.openai_keys (
  user_id uuid primary key references auth.users (id) on delete cascade,
  encrypted_key text not null check (encrypted_key ~ '^v1:[A-Za-z0-9+/]+={0,2}$'),
  last_four text not null check (length(last_four) = 4),
  saved_at timestamptz not null default now()
);

alter table public.openai_keys enable row level security;
-- service_role too: the backend connects as postgres, so no API key may read these.
revoke all on public.openai_keys from anon, authenticated, service_role;
