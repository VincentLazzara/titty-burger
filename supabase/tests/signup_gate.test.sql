-- pgtap:signup_gate (WP-10.41, 0034): only the owner's Google account signs in. Supabase Auth's
-- before-user-created hook calls app_private.before_user_created_hook(event) before it creates a user;
-- the hook lets the user in when its email is on app_private.signup_allowlist (an exact address, or a
-- domain matched exactly after the last '@') and otherwise rejects with the stable message
-- 'not_a_cool_guy', which the web library recognises. Only supabase_auth_admin can call it.
begin;
select plan(17);

-- ---------------------------------------------------------------------------------------------
-- Schema and grants (6)
-- ---------------------------------------------------------------------------------------------

select has_table('app_private', 'signup_allowlist', 'app_private.signup_allowlist exists');
select ok((select relrowsecurity from pg_class where oid = 'app_private.signup_allowlist'::regclass),
  'RLS is on for signup_allowlist');
select has_function('app_private', 'before_user_created_hook', array['jsonb'],
  'the hook function exists');
select ok(
  (select p.prosecdef and p.proconfig @> array['search_path=""'] from pg_proc p
   where p.oid = 'app_private.before_user_created_hook(jsonb)'::regprocedure),
  'the hook is SECURITY DEFINER with an empty search_path');
select ok(
  has_function_privilege('supabase_auth_admin', 'app_private.before_user_created_hook(jsonb)', 'EXECUTE')
  and has_schema_privilege('supabase_auth_admin', 'app_private', 'USAGE'),
  'supabase_auth_admin can call the hook');
select ok(
  not has_function_privilege('public', 'app_private.before_user_created_hook(jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.before_user_created_hook(jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.before_user_created_hook(jsonb)', 'EXECUTE')
  and not has_function_privilege('service_role', 'app_private.before_user_created_hook(jsonb)', 'EXECUTE')
  and not has_table_privilege('supabase_auth_admin', 'app_private.signup_allowlist', 'SELECT'),
  'nobody else can call it, and Auth reads the allowlist only through it');

-- ---------------------------------------------------------------------------------------------
-- Entries (2)
-- ---------------------------------------------------------------------------------------------

select throws_ok($$insert into app_private.signup_allowlist (entry) values ('Someone@Example.test')$$,
  '23514', null, 'an entry is stored lower case');
select throws_ok($$insert into app_private.signup_allowlist (entry) values ('a@b@c.test')$$,
  '23514', null, 'an entry is one address or one domain');

insert into app_private.signup_allowlist (entry, note) values
  ('owner@gate.test', 'the owner'),
  ('cool.test', 'a test domain');

create function pg_temp.event(p_email text) returns jsonb language sql as $$
  select jsonb_build_object(
    'metadata', jsonb_build_object('uuid', gen_random_uuid(), 'time', now(), 'name', 'before-user-created',
      'ip_address', '127.0.0.1'),
    'user', jsonb_build_object('id', gen_random_uuid(), 'aud', 'authenticated', 'role', '', 'email', p_email,
      'phone', '', 'app_metadata', jsonb_build_object('provider', 'google', 'providers', jsonb_build_array('google')),
      'user_metadata', '{}'::jsonb, 'identities', '[]'::jsonb, 'is_anonymous', false))
$$;

-- ---------------------------------------------------------------------------------------------
-- The hook, with the payload Supabase Auth sends (9). The tests cannot SET ROLE supabase_auth_admin; its
-- EXECUTE grant is checked above.
-- ---------------------------------------------------------------------------------------------

select is(app_private.before_user_created_hook(pg_temp.event('owner@gate.test')), '{}'::jsonb,
  'an allowed email gets in');
select is(app_private.before_user_created_hook(pg_temp.event('  Owner@Gate.TEST ')), '{}'::jsonb,
  'the address is compared without case or spaces');
select is(app_private.before_user_created_hook(pg_temp.event('anyone@cool.test')), '{}'::jsonb,
  'an address at an allowed domain gets in');

select is(app_private.before_user_created_hook(pg_temp.event('stranger@gmail.com')),
  '{"error": {"http_code": 403, "message": "not_a_cool_guy"}}'::jsonb,
  'any other email is refused with not_a_cool_guy');
select is(app_private.before_user_created_hook(pg_temp.event('other@gate.test')) #>> '{error,message}',
  'not_a_cool_guy', 'an allowed address does not let in its domain');
select is(app_private.before_user_created_hook(pg_temp.event('x@sub.cool.test')) #>> '{error,message}',
  'not_a_cool_guy', 'a subdomain of an allowed domain is refused');
select is(app_private.before_user_created_hook(pg_temp.event('x@notcool.test')) #>> '{error,message}',
  'not_a_cool_guy', 'a lookalike domain is refused');
select is(app_private.before_user_created_hook(pg_temp.event('x@cool.test@gmail.com')) #>> '{error,message}',
  'not_a_cool_guy', 'the domain is the part after the last @');
select is(app_private.before_user_created_hook(pg_temp.event('')) #>> '{error,message}',
  'not_a_cool_guy', 'a user with no email (phone, anonymous) is refused');

select * from finish();
rollback;
