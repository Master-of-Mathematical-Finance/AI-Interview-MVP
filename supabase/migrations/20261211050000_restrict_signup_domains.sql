-- Only University of Toronto email addresses may create Superday accounts.
-- Wired up as Supabase Auth's "before user created" hook (see config.jsonc and,
-- for hosted projects, Authentication > Hooks in the dashboard).

create function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  email text := lower(coalesce(event -> 'user' ->> 'email', ''));
  domain text := split_part(email, '@', 2);
begin
  if position('@' in email) > 1 and domain in ('mail.utoronto.ca', 'utoronto.ca') then
    return '{}'::jsonb;
  end if;

  return jsonb_build_object(
    'error', jsonb_build_object(
      'http_code', 403,
      'message', 'Superday is only available to University of Toronto email addresses.'
    )
  );
end;
$$;

grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_before_user_created(jsonb) from authenticated, anon, public;
