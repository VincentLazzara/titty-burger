-- pgTAP helpers in schema `tests` (WP-0.3). Conventions: supabase/README.md.
-- pg_prove runs files in name order, so this file runs first and commits.
-- It is a TAP file too: pg_prove treats every *.sql in supabase/tests as a test.
begin;
set local client_min_messages = warning;

-- Serializes concurrent runs on the shared local stack.
select pg_advisory_xact_lock(hashtext('saver.tests.helpers'));

create extension if not exists pgtap with schema extensions;
create schema if not exists tests;

-- Creates a user that GoTrue accepts. With a password, the user can also sign in
-- through the local Auth API. The default email is unique per call.
create or replace function tests.create_user(
  identifier text,
  email text default null,
  password text default null,
  metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
  v_email text := coalesce(email, identifier || '-' || left(v_id::text, 8) || '@saver.test');
begin
  if identifier is null or identifier = '' then
    raise exception 'tests.create_user: identifier is required';
  end if;
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change, email_change_token_new,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token
  ) values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
    case when password is null then null
      else extensions.crypt(password, extensions.gen_salt('bf')) end,
    now(),
    '{"provider": "email", "providers": ["email"]}'::jsonb,
    jsonb_build_object('test_identifier', identifier) || coalesce(metadata, '{}'::jsonb),
    now(), now(), '', '', '', '', '', '', '', ''
  );
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  values (
    v_id::text, v_id,
    jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
    'email', now(), now()
  );
  return v_id;
end;
$$;

create or replace function tests.user_id(identifier text) returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  select array_agg(u.id) into v_ids
  from auth.users u
  where u.raw_user_meta_data ->> 'test_identifier' = identifier;
  if v_ids is null then
    raise exception 'tests.user_id: no test user "%"', identifier;
  elsif cardinality(v_ids) > 1 then
    raise exception 'tests.user_id: % test users named "%"', cardinality(v_ids), identifier;
  end if;
  return v_ids[1];
end;
$$;

-- Claims shaped like a GoTrue access token for this user.
create or replace function tests.user_claims(p_user_id uuid) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  u auth.users;
  v_now bigint := extract(epoch from now())::bigint;
begin
  select * into u from auth.users where id = p_user_id;
  if not found then
    raise exception 'tests.user_claims: no user %', p_user_id;
  end if;
  return jsonb_build_object(
    'aud', 'authenticated',
    'sub', u.id::text,
    'role', 'authenticated',
    'email', coalesce(u.email, ''),
    'phone', coalesce(u.phone, ''),
    'app_metadata', coalesce(u.raw_app_meta_data, '{}'::jsonb),
    'user_metadata', coalesce(u.raw_user_meta_data, '{}'::jsonb),
    'aal', 'aal1',
    'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', v_now)),
    'session_id', gen_random_uuid()::text,
    'is_anonymous', false,
    'iat', v_now,
    'exp', v_now + 3600
  );
end;
$$;

-- The act_as functions must stay SECURITY INVOKER with no SET clause: a SET clause
-- reverts set_config(..., true) when the function returns. Effects last until the
-- end of the transaction, so every test file runs inside begin ... rollback.
create or replace function tests._set_identity(p_role text, p_claims jsonb) returns void
language plpgsql
as $$
begin
  perform pg_catalog.set_config('role', p_role, true);
  perform pg_catalog.set_config('request.jwt.claims', coalesce(p_claims::text, ''), true);
  perform pg_catalog.set_config('request.jwt.claim.sub', coalesce(p_claims ->> 'sub', ''), true);
  perform pg_catalog.set_config('request.jwt.claim.role', coalesce(p_claims ->> 'role', ''), true);
end;
$$;

create or replace function tests.act_as(p_user_id uuid, extra_claims jsonb default '{}'::jsonb)
returns void
language plpgsql
as $$
begin
  perform tests._set_identity(
    'authenticated', tests.user_claims(p_user_id) || coalesce(extra_claims, '{}'::jsonb)
  );
end;
$$;

create or replace function tests.act_as(identifier text, extra_claims jsonb default '{}'::jsonb)
returns void
language plpgsql
as $$
begin
  perform tests.act_as(tests.user_id(identifier), extra_claims);
end;
$$;

create or replace function tests.act_as_anon() returns void
language plpgsql
as $$
begin
  perform tests._set_identity('anon', '{"role": "anon"}'::jsonb);
end;
$$;

create or replace function tests.act_as_service_role() returns void
language plpgsql
as $$
begin
  perform tests._set_identity('service_role', '{"role": "service_role"}'::jsonb);
end;
$$;

-- Back to the session user (postgres): owner of the schema, bypasses RLS.
-- Use it for setup and for internal functions that pg_cron calls.
create or replace function tests.act_as_postgres() returns void
language plpgsql
as $$
begin
  perform tests._set_identity('none', null);
end;
$$;

-- Sync helpers (WP-0.5a). They run as the caller, so the RPCs see the act_as identity.
-- A client hlc at now() + p_offset_ms. now() is fixed inside a test transaction, so order edits
-- by counter.
create or replace function tests.hlc(p_counter int, p_device uuid, p_offset_ms bigint default 0)
returns text
language sql
stable
as $$
  select lpad((floor(extract(epoch from now()) * 1000)::bigint + p_offset_ms)::text, 15, '0')
    || ':' || lpad(p_counter::text, 5, '0') || ':' || p_device::text
$$;

-- One sync_push change. Every field gets p_version; a delete or restore gets versions.deleted_at.
create or replace function tests.change(
  p_entity text, p_id uuid, p_fields jsonb, p_version text, p_op text default 'upsert',
  p_client_change_id uuid default null
) returns jsonb
language sql
volatile
as $$
  select jsonb_build_object(
    'client_change_id', coalesce(p_client_change_id, gen_random_uuid()),
    'entity', p_entity, 'id', p_id, 'op', p_op, 'fields', coalesce(p_fields, '{}'::jsonb),
    'versions', case when p_op in ('delete', 'restore') then jsonb_build_object('deleted_at', p_version)
      else (select coalesce(jsonb_object_agg(k, p_version), '{}'::jsonb)
            from jsonb_object_keys(coalesce(p_fields, '{}'::jsonb)) k) end)
$$;

-- One upsert with explicit versions, for map keys ('<field>.<key>') or per-field versions (WP-0.5b).
create or replace function tests.change_v(
  p_entity text, p_id uuid, p_fields jsonb, p_versions jsonb, p_client_change_id uuid default null
) returns jsonb
language sql
volatile
as $$
  select jsonb_build_object(
    'client_change_id', coalesce(p_client_change_id, gen_random_uuid()), 'entity', p_entity, 'id', p_id,
    'op', 'upsert', 'fields', coalesce(p_fields, '{}'::jsonb), 'versions', coalesce(p_versions, '{}'::jsonb))
$$;

create or replace function tests.push(p_device uuid, p_changes jsonb, p_extra jsonb default '{}'::jsonb)
returns jsonb
language sql
volatile
as $$
  select public.sync_push(
    jsonb_build_object('protocol_version', 1, 'device_id', p_device, 'changes', p_changes) || p_extra)
$$;

-- The ack of a one-change push.
create or replace function tests.push1(p_device uuid, p_change jsonb) returns jsonb
language sql
volatile
as $$
  select tests.push(p_device, jsonb_build_array(p_change)) -> 'acks' -> 0
$$;

create or replace function tests.register_device(
  p_device uuid, p_platform text default 'mac', p_extra jsonb default '{}'::jsonb
) returns jsonb
language sql
volatile
as $$
  select public.register_device(
    jsonb_build_object('protocol_version', 1, 'device_id', p_device, 'platform', p_platform) || p_extra)
$$;

revoke all on schema tests from public;
grant usage on schema tests to anon, authenticated, service_role;
revoke execute on all functions in schema tests from public;
grant execute on all functions in schema tests to anon, authenticated, service_role;

select plan(1);
select has_function('tests', 'act_as', array['text', 'jsonb'], 'pgTAP helpers are installed');
select * from finish();
commit;
