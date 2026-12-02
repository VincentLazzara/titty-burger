-- Signup gate (WP-10.41): only the owner's Google account signs in. Supabase Auth's before-user-created hook
-- calls app_private.before_user_created_hook(event) just before it inserts a new auth.users row (Google
-- sign-in, email sign-up, the admin API); it never runs for a user who already exists, so existing sign-ins are
-- not affected. The hook lets the user in when its email is on app_private.signup_allowlist and otherwise
-- rejects with HTTP 403 and the stable message 'not_a_cool_guy'. Auth turns that into the error_description of
-- its redirect back to the site, and the web library sends that visitor to the same video as a wrong answer at
-- its Salty Spitoon door. The door's word is a joke; this hook is the lock.
--
-- Entries: an exact address ('someone@example.com') or a domain ('saver.test'), lower case. A domain matches
-- the part of the address after its last '@', exactly (no subdomains). The table starts empty: with the hook
-- on and no rows, nobody new gets in. The hosted owner row and the hook setting are applied by hand
-- (docs/dev-plan/22-phase-10.md, WP-10.41); the local stack keeps the hook off (supabase/config.toml).
--
-- Grants: Auth connects as supabase_auth_admin. It gets USAGE on app_private and EXECUTE on this one function
-- (every other app_private function stays closed to it: default privileges revoke EXECUTE from public). The
-- function is SECURITY DEFINER, owned by postgres, so it reads the allowlist past RLS; supabase_auth_admin has
-- no privilege on the table itself.

create table app_private.signup_allowlist (
  entry text primary key
    check (entry = lower(btrim(entry)) and entry ~ '^([^@[:space:]]+@)?[^@[:space:]]+\.[^@[:space:]]+$'),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now()
);
alter table app_private.signup_allowlist enable row level security;
revoke all on table app_private.signup_allowlist from public, anon, authenticated, service_role;

create function app_private.before_user_created_hook(event jsonb) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '5s'
as $$
declare
  v_email text := lower(btrim(coalesce(event #>> '{user,email}', '')));
  v_domain text := substring(v_email from '@([^@]*)$');
begin
  if v_domain is not null and exists (
    select 1 from app_private.signup_allowlist a where a.entry in (v_email, v_domain)
  ) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'not_a_cool_guy'));
end;
$$;

revoke all on function app_private.before_user_created_hook(jsonb) from public, anon, authenticated, service_role;
grant usage on schema app_private to supabase_auth_admin;
grant execute on function app_private.before_user_created_hook(jsonb) to supabase_auth_admin;
