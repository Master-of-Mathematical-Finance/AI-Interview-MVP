begin;
select plan(6);

select is(public.hook_before_user_created('{"user": {"email": "alice@mail.utoronto.ca"}}'), '{}'::jsonb, 'mail.utoronto.ca allowed');
select is(public.hook_before_user_created('{"user": {"email": "Bob@UTORONTO.CA"}}'), '{}'::jsonb, 'utoronto.ca allowed, case-insensitive');
select is(
  (public.hook_before_user_created('{"user": {"email": "eve@gmail.com"}}') -> 'error' ->> 'http_code')::int,
  403, 'other domains rejected with 403'
);
select ok(
  public.hook_before_user_created('{"user": {"email": "eve@evilutoronto.ca"}}') ? 'error',
  'look-alike domain rejected'
);
select ok(
  public.hook_before_user_created('{"user": {"phone": "+14165550000"}}') ? 'error',
  'accounts without an email are rejected'
);
select ok(
  not has_function_privilege('authenticated', 'public.hook_before_user_created(jsonb)', 'execute'),
  'signed-in users cannot call the hook'
);

select * from finish();
rollback;
