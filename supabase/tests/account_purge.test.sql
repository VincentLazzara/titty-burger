-- pgtap:account_purge (WP-0.5d, docs/dev-plan/03 Account deletion, 02 §3): delete_account checks the email, records
-- the request, clears APNs tokens, cancels item jobs and queues purge_account; every client RPC then answers
-- account_deleted; the worker steps storage, rows, auth run in order, each one idempotent. A writing client RPC that
-- passed protocol_check before delete_account committed applies nothing.
begin;
select plan(39);

select tests.create_user('ap_a', 'ap-a@saver.test') as a \gset
select tests.create_user('ap_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as item1, gen_random_uuid() as prod1, gen_random_uuid() as cover1, gen_random_uuid() as coll1,
       gen_random_uuid() as rule1, gen_random_uuid() as rev1, gen_random_uuid() as rem1, gen_random_uuid() as item_b \gset
select encode(sha256('ap-cover'::bytea), 'hex') as sha1 \gset

-- Rows of every client-writable kind for user A; one row for user B.
select tests.act_as('ap_a');
select tests.register_device(:'dev_a', 'ios', '{"apns_token": "ap-token-a", "apns_env": "production"}') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "note", "captured_by": "ios", "title": "Note"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'prod1', '{"type": "product", "captured_by": "ios"}', tests.hlc(1, :'dev_a')),
  tests.change('assets', :'cover1', jsonb_build_object('item_id', :'prod1', 'role', 'original', 'acquisition', 'share',
    'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha1', 'bucket', 'originals', 'storage_path', :'a' || '/' || :'sha1',
    'state', 'pending_upload', 'origin_device_id', :'dev_a'), tests.hlc(1, :'dev_a')),
  tests.change('product_details', :'prod1', '{"price": 5}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'prod1', jsonb_build_object('cover_asset_id', :'cover1'), tests.hlc(2, :'dev_a')),
  tests.change('collections', :'coll1', '{"name": "Ideas", "sort_key": "a0"}', tests.hlc(1, :'dev_a')),
  tests.change('tag_rules', :'rule1', '{"match_kind": "type", "match_value": "note", "tag": "notes"}', tests.hlc(1, :'dev_a')),
  tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'item1', 'collection_id', :'coll1',
    'added_at', now()), tests.hlc(1, :'dev_a')),
  tests.change('note_revisions', :'rev1', jsonb_build_object('item_id', :'item1', 'device_id', :'dev_a',
    'body_md', 'Hello'), tests.hlc(1, :'dev_a')),
  tests.change('reminders', :'rem1', jsonb_build_object('item_id', :'prod1', 'kind', 'absolute',
    'fire_at_requested', now() + interval '1 day'), tests.hlc(1, :'dev_a')),
  tests.change('user_settings', :'a', jsonb_build_object('default_collection_id', :'coll1'), tests.hlc(1, :'dev_a'))
)) as r \gset
select is(array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied'],
  'user A has a library');
select tests.act_as('ap_b');
select tests.register_device(:'dev_b', 'mac') as ignored \gset
select tests.push1(:'dev_b', tests.change('items', :'item_b', '{"type": "note", "captured_by": "mac"}',
  tests.hlc(1, :'dev_b'))) as ignored \gset

select tests.act_as_postgres();
insert into storage.objects (bucket_id, name, metadata) values ('originals', :'a' || '/' || :'sha1', '{"size": 10}');

-- ---------------------------------------------------------------------------------------------
-- delete_account
-- ---------------------------------------------------------------------------------------------

select tests.act_as('ap_a');
select is(public.delete_account('{"protocol_version": 1, "confirm_email": "someone@saver.test"}') ->> 'status',
  'email_mismatch', 'another email is refused');
select tests.act_as_postgres();
select ok(not exists (select 1 from app_private.account_deletions where user_id = :'a'), 'and records nothing');
select tests.act_as('ap_a');
select is(public.delete_account('{"protocol_version": 1, "confirm_email": " AP-A@saver.test "}') ->> 'status',
  'requested', 'the session''s email starts the deletion');
select tests.act_as_postgres();
select is((select state from app_private.account_deletions where user_id = :'a'), 'requested', 'the request is recorded');
select is((select apns_token from public.devices where id = :'dev_a'), null, 'the APNs tokens are cleared');
select is((select state from app_private.jobs where item_id = :'prod1' and kind = 'polish'), 'cancelled',
  'the account''s item jobs are cancelled');
select results_eq(
  format('select state, user_id from app_private.jobs where kind = %L and user_id = %L', 'purge_account', :'a'),
  format('values (%L::text, %L::uuid)', 'queued', :'a'), 'a purge_account job is queued');

select tests.act_as('ap_a');
select is(
  array[
    tests.push(:'dev_a', '[]'::jsonb) ->> 'status',
    public.sync_pull('{"protocol_version": 1, "since": 0}') ->> 'status',
    public.sync_snapshot('{"protocol_version": 1}') ->> 'status',
    tests.register_device(:'dev_a', 'ios') ->> 'status',
    public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', :'cover1')) ->> 'status',
    public.delete_account('{"protocol_version": 1, "confirm_email": "ap-a@saver.test"}') ->> 'status'],
  array_fill('account_deleted'::text, array[6]), 'every client RPC answers account_deleted during the deletion');
select ok((tests.push(:'dev_a', '[]'::jsonb) - 'server_time') @> '{"status": "account_deleted", "upgrade_required": false, "acks": []}',
  'the answer keeps the RPC''s usual keys and applies nothing');
select tests.act_as('ap_b');
select is(public.sync_pull('{"protocol_version": 1, "since": 0}') ->> 'status', null, 'another user syncs as usual');

-- ---------------------------------------------------------------------------------------------
-- Worker steps
-- ---------------------------------------------------------------------------------------------

-- Other accounts' maintenance jobs left queued by earlier runs on this stack (a claim takes at most
-- 50) are hidden for this transaction, so the claim reaches this account's job.
select tests.act_as_postgres();
update pgmq.q_maintenance q set vt = clock_timestamp() + interval '1 hour'
where not exists (select 1 from app_private.jobs j where j.msg_id = q.msg_id and j.user_id = :'a');
select tests.act_as_service_role();
select j as claim from jsonb_array_elements(public.job_claim('{"queue": "maintenance", "max": 50}') -> 'jobs') j
where j ->> 'kind' = 'purge_account' and j -> 'inputs' ->> 'user_id' = :'a' \gset
select ok(:'claim'::jsonb ->> 'claim_token' is not null, 'the worker claims the purge_account job');
select jsonb_build_object('job_id', :'claim'::jsonb ->> 'job_id', 'claim_token', :'claim'::jsonb ->> 'claim_token') as tok \gset

select is(public.account_deletion_next(:'tok'::jsonb) -> 'deletion' ->> 'step', 'storage', 'the first step is storage');
select is(public.account_deletion_next(jsonb_build_object('job_id', :'claim'::jsonb ->> 'job_id',
  'claim_token', gen_random_uuid())) ->> 'status', 'superseded', 'another claim token is refused');
select is(public.purge_account_rows(:'tok'::jsonb) ->> 'status', 'invalid', 'rows cannot run before its step');
select is(public.account_deletion_update(:'tok'::jsonb || '{"state": "rows"}') ->> 'status', 'invalid',
  'a step cannot be skipped');
select is(
  array[public.account_deletion_update(:'tok'::jsonb || '{"state": "storage", "error": "Storage API 503"}') ->> 'status',
        public.account_deletion_update(:'tok'::jsonb || '{"state": "storage"}') -> 'deletion' ->> 'error'],
  array['ok', 'Storage API 503'], 'the storage step can be recorded again and keeps its error');
select is(public.account_deletion_update(:'tok'::jsonb || '{"state": "rows"}') ->> 'status', 'invalid',
  'rows waits until no object remains under the user''s prefix');

select tests.act_as_postgres();
set local storage.allow_delete_query = 'true';
delete from storage.objects where name like :'a' || '/%';
select tests.act_as_service_role();
select ok(public.account_deletion_update(:'tok'::jsonb || '{"state": "rows", "error": null}') -> 'deletion'
  @> '{"state": "rows", "step": "rows", "error": null}', 'once the objects are gone, step rows starts and the error clears');
select public.purge_account_rows(:'tok'::jsonb) as purge \gset
select is(:'purge'::jsonb ->> 'status', 'ok', 'purge_account_rows runs in step rows');
select ok((:'purge'::jsonb -> 'deleted' ->> 'items')::int = 2 and (:'purge'::jsonb -> 'deleted' ->> 'devices')::int = 1,
  'it reports what it deleted');

select tests.act_as_postgres();
select is(
  (select sum(n) from (
     select count(*) as n from public.items where user_id = :'a'
     union all select count(*) from public.assets where user_id = :'a'
     union all select count(*) from public.collections where user_id = :'a'
     union all select count(*) from public.item_collections where user_id = :'a'
     union all select count(*) from public.item_tags where user_id = :'a'
     union all select count(*) from public.tag_rules where user_id = :'a'
     union all select count(*) from public.note_revisions where user_id = :'a'
     union all select count(*) from public.product_details where user_id = :'a'
     union all select count(*) from public.reminders where user_id = :'a'
     union all select count(*) from public.user_settings where user_id = :'a'
     union all select count(*) from public.devices where user_id = :'a'
     union all select count(*) from app_private.change_log where user_id = :'a'
     union all select count(*) from app_private.change_receipts where user_id = :'a'
     union all select count(*) from app_private.sync_counters where user_id = :'a'
     union all select count(*) from app_private.jobs where user_id = :'a' and kind <> 'purge_account') x),
  0::numeric, 'no row of the user remains');
select ok(exists (select 1 from app_private.jobs where id = (:'claim'::jsonb ->> 'job_id')::uuid and state = 'running')
  and exists (select 1 from app_private.account_deletions where user_id = :'a'),
  'the purge_account job and the deletion record stay');
select ok(exists (select 1 from public.items where id = :'item_b'), 'another user''s rows stay');

select tests.act_as_service_role();
select is(
  (select coalesce(sum(value::int), 0) from jsonb_each_text(public.purge_account_rows(:'tok'::jsonb) -> 'deleted')),
  0::bigint, 'purge_account_rows runs again and finds nothing');
select is(public.account_deletion_update(:'tok'::jsonb || '{"state": "auth"}') ->> 'status', 'ok', 'step auth starts');
select is(public.account_deletion_update(:'tok'::jsonb || '{"state": "done"}') ->> 'status', 'invalid',
  'done waits until the Auth user is deleted');
select tests.act_as_postgres();
delete from auth.users where id = :'a';
select tests.act_as_service_role();
select is(public.account_deletion_update(:'tok'::jsonb || '{"state": "done"}') -> 'deletion' ->> 'state', 'done',
  'after the Auth user is deleted the deletion is done');
select is(public.account_deletion_next(:'tok'::jsonb) -> 'deletion' -> 'step', 'null'::jsonb, 'no step is left');
select is(public.purge_account_rows(:'tok'::jsonb) ->> 'status', 'ok', 'purge_account_rows is still harmless after done');
select is(public.job_complete(:'tok'::jsonb || jsonb_build_object('input_key', :'claim'::jsonb ->> 'input_key'))
  ->> 'status', 'done', 'the purge_account job completes');
select is(public.account_deletion_next(:'tok'::jsonb) ->> 'status', 'superseded',
  'the steps refuse a job that is no longer running');

select tests.act_as('ap_b');
select throws_ok($$select public.purge_account_rows('{}')$$, '42501', null, 'authenticated cannot call purge_account_rows');

-- ---------------------------------------------------------------------------------------------
-- A writing RPC that passed protocol_check while delete_account held the user lock
-- ---------------------------------------------------------------------------------------------
-- One session cannot run two transactions at once. This protocol_check lets the call pass and then records the
-- deletion, as delete_account does when it commits while the call waits in lock_user. The rollback restores it.

select tests.act_as_postgres();
select tests.create_user('ap_c') as c \gset
select gen_random_uuid() as dev_c, gen_random_uuid() as item_c, gen_random_uuid() as asset_c,
       gen_random_uuid() as item_c2, encode(sha256('ap-race'::bytea), 'hex') as sha_c \gset
select tests.act_as('ap_c');
select tests.register_device(:'dev_c', 'ios', '{"apns_token": "ap-token-c", "apns_env": "production"}') as ignored \gset
select tests.push(:'dev_c', jsonb_build_array(
  tests.change('items', :'item_c', '{"type": "image", "captured_by": "ios"}', tests.hlc(1, :'dev_c')),
  tests.change('assets', :'asset_c', jsonb_build_object('item_id', :'item_c', 'role', 'original', 'acquisition', 'share',
    'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha_c', 'bucket', 'originals', 'storage_path', :'c' || '/' || :'sha_c',
    'state', 'pending_upload', 'origin_device_id', :'dev_c'), tests.hlc(1, :'dev_c')))) as ignored \gset
select tests.act_as_postgres();
insert into storage.objects (bucket_id, name, metadata) values ('originals', :'c' || '/' || :'sha_c', '{"size": 10}');
select count(*) as receipts_c from app_private.change_receipts where user_id = :'c' \gset
create or replace function app_private.protocol_check(p jsonb) returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
begin
  insert into app_private.account_deletions (user_id, state) values (auth.uid(), 'requested')
  on conflict (user_id) do nothing;
  return null;
end;
$$;

select tests.act_as('ap_c');
select ok((tests.push(:'dev_c', jsonb_build_array(tests.change('items', :'item_c2', '{"type": "note", "captured_by": "ios"}',
    tests.hlc(2, :'dev_c')))) - 'server_time') @> '{"status": "account_deleted", "acks": [], "full_resync_required": false}',
  'sync_push checks the deletion again after the user lock');
select is(tests.register_device(:'dev_c', 'ios', '{"apns_token": "ap-token-c2"}') ->> 'status', 'account_deleted',
  'register_device checks the deletion again after the user lock');
select is(public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', :'asset_c')) ->> 'status',
  'account_deleted', 'asset_mark_uploaded checks the deletion again after the user lock');
select tests.act_as_postgres();
select ok(not exists (select 1 from public.items where id = :'item_c2')
  and (select count(*) from app_private.change_receipts where user_id = :'c') = :'receipts_c'::bigint,
  'the push applied nothing and wrote no receipt');
select is((select apns_token from public.devices where id = :'dev_c'), 'ap-token-c', 'the APNs token is not set again');
select is((select state from public.assets where id = :'asset_c'), 'pending_upload', 'the asset is not marked uploaded');

select * from finish();
rollback;
