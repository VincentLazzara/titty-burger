-- pgtap:authz_rpc (WP-0.5e, docs/dev-plan/02 §1): every client and worker RPC is classified and set up as §1
-- says; anon and the wrong role cannot call any of them; each RPC called by user A (or for A's job) with user
-- B's ids, including mixed-owner nested references, is refused and writes nothing. Field-level cases are in
-- authz_core. A new RPC must join one of the two lists below and add its cross-user cases here.
begin;
select plan(68);

\set client_rpcs '{public.sync_push(jsonb),public.sync_pull(jsonb),public.sync_snapshot(jsonb),public.register_device(jsonb),public.asset_mark_uploaded(jsonb),public.delete_account(jsonb),public.search(jsonb),public.refresh_claim(jsonb),public.assistant_log(jsonb),public.assistant_apply(jsonb),public.assistant_context(jsonb),public.polish_claim_mine(jsonb),public.polish_heartbeat_mine(jsonb),public.polish_complete_mine(jsonb),public.polish_fail_mine(jsonb),public.polish_cutout_begin_mine(jsonb),public.polish_cutout_end_mine(jsonb),public.push_subscribe(jsonb),public.push_unsubscribe(jsonb),public.media_mark_uploaded(jsonb),public.trash_item_for_bench(uuid)}'
\set worker_rpcs '{public.job_claim(jsonb),public.job_heartbeat(jsonb),public.job_complete(jsonb),public.job_fail(jsonb),public.queue_depths(jsonb),public.storage_gc_candidates(jsonb),public.storage_gc_done(jsonb),public.account_deletion_next(jsonb),public.account_deletion_update(jsonb),public.purge_account_rows(jsonb),public.apns_jwt_get(jsonb),public.apns_jwt_put(jsonb),public.apns_record_results(jsonb),public.test_run_cron(jsonb),public.test_jobs(jsonb),public.test_release_claim(jsonb),public.auction_alerts_pending(jsonb),public.auction_alerts_record(jsonb),public.ai_title_complete(jsonb),public.ai_title_fail(jsonb),public.ai_titles_backfill(jsonb)}'

-- The SQLSTATE of calling public.<fn>('{}') as the current role, or 'ok'. An argument of another type than jsonb
-- (trash_item_for_bench(uuid), 0047) gets a null of its type.
create function pg_temp.call_state(p_fn regprocedure) returns text
language plpgsql
as $$
begin
  execute format('select %s(%s)', p_fn::regproc, (
    select string_agg(case when t = 'jsonb'::regtype then '''{}''::jsonb' else format('null::%s', t::regtype) end, ', '
                      order by n)
    from pg_proc p, unnest(p.proargtypes::regtype[]) with ordinality as a(t, n) where p.oid = p_fn));
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
-- Claims from the shared queue until every job in p_jobs is claimed (other claims roll back with the test).
-- Returns {<job_id>: claim}.
create function pg_temp.claim(p_queue text, p_jobs uuid[]) returns jsonb
language plpgsql
as $$
declare
  v_claims jsonb := '{}';
begin
  for i in 1 .. 20 loop
    select v_claims || coalesce(jsonb_object_agg(j ->> 'job_id', j), '{}') into v_claims
    from jsonb_array_elements(public.job_claim(jsonb_build_object('queue', p_queue, 'max', 50)) -> 'jobs') j
    where (j ->> 'job_id')::uuid = any(p_jobs);
    exit when (select count(*) from jsonb_object_keys(v_claims)) = cardinality(p_jobs);
  end loop;
  return v_claims;
end;
$$;
grant execute on function pg_temp.call_state(regprocedure) to anon, authenticated, service_role;
grant execute on function pg_temp.claim(text, uuid[]) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Catalog: every function in public is a client or a worker RPC with the §1 settings and grants (6)
-- ---------------------------------------------------------------------------------------------

select is(
  array(select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.oid <> all((:'client_rpcs'::text[] || :'worker_rpcs'::text[])::regprocedure[])
        order by 1),
  '{}'::text[], 'every function in public is a listed client or worker RPC');
select is(
  array(select f from unnest(:'client_rpcs'::text[] || :'worker_rpcs'::text[]) f where to_regprocedure(f) is null),
  '{}'::text[], 'every listed RPC exists');
select is(
  array(select f from unnest(:'client_rpcs'::text[]) f
        where not has_function_privilege('authenticated', f, 'EXECUTE')
           or has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('public', f, 'EXECUTE')
           or has_function_privilege('service_role', f, 'EXECUTE')),
  '{}'::text[], 'client RPCs are executable by authenticated only');
select is(
  array(select f from unnest(:'worker_rpcs'::text[]) f
        where not has_function_privilege('service_role', f, 'EXECUTE')
           or has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('public', f, 'EXECUTE')
           or has_function_privilege('authenticated', f, 'EXECUTE')),
  '{}'::text[], 'worker and test-only RPCs are executable by service_role only');
select is(
  array(select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and not (p.prosecdef and p.proconfig @> array['search_path=""', 'statement_timeout=30s'])),
  '{}'::text[], 'every RPC is SECURITY DEFINER with an empty search_path and a 30 s timeout');
select is(
  array(select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private'
          and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')
               or has_function_privilege('service_role', p.oid, 'EXECUTE'))),
  '{}'::text[], 'no role can call an internal app_private function');

-- ---------------------------------------------------------------------------------------------
-- anon and the wrong role (3)
-- ---------------------------------------------------------------------------------------------

select tests.create_user('ar_a') as a \gset
select tests.create_user('ar_b') as b \gset
select (select email from auth.users where id = :'a') as email_a, (select email from auth.users where id = :'b') as email_b \gset

select tests.act_as_anon();
select is(
  array(select f || ' ' || pg_temp.call_state(f::regprocedure)
        from unnest(:'client_rpcs'::text[] || :'worker_rpcs'::text[]) f
        where pg_temp.call_state(f::regprocedure) <> '42501'),
  '{}'::text[], 'anon cannot call any RPC');
select tests.act_as('ar_a');
select is(
  array(select f || ' ' || pg_temp.call_state(f::regprocedure) from unnest(:'worker_rpcs'::text[]) f
        where pg_temp.call_state(f::regprocedure) <> '42501'),
  '{}'::text[], 'a signed-in user cannot call worker or test-only RPCs');
select tests.act_as_service_role();
select is(
  array(select f || ' ' || pg_temp.call_state(f::regprocedure) from unnest(:'client_rpcs'::text[]) f
        where pg_temp.call_state(f::regprocedure) <> '42501'),
  '{}'::text[], 'the service role cannot call client RPCs');

-- ---------------------------------------------------------------------------------------------
-- Rows for both users: a product whose cover is uploaded (its polish job is queued), a collection, a tag
-- rule, a membership, a note revision and a reminder.
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as item_a, gen_random_uuid() as cover_a, gen_random_uuid() as rev_a, gen_random_uuid() as coll_a,
       gen_random_uuid() as item_b, gen_random_uuid() as cover_b, gen_random_uuid() as rev_b, gen_random_uuid() as coll_b,
       gen_random_uuid() as rule_b, gen_random_uuid() as member_b, gen_random_uuid() as rem_b,
       gen_random_uuid() as lot_b \gset
select encode(sha256('ar-a'::bytea), 'hex') as sha_a, encode(sha256('ar-b'::bytea), 'hex') as sha_b,
       encode(sha256('ar-pol'::bytea), 'hex') as sha_pol \gset

create function pg_temp.library(p_uid uuid, p_dev uuid, p_item uuid, p_cover uuid, p_sha text, p_rev uuid, p_coll uuid)
returns jsonb
language sql
as $$
  select tests.push(p_dev, jsonb_build_array(
    tests.change('items', p_item, '{"type": "product", "captured_by": "mac", "title": "Lamp"}', tests.hlc(1, p_dev)),
    tests.change('assets', p_cover, jsonb_build_object('item_id', p_item, 'role', 'original', 'acquisition', 'page_local',
      'mime', 'image/jpeg', 'bytes', 10, 'sha256', p_sha, 'bucket', 'originals', 'storage_path', p_uid || '/' || p_sha,
      'state', 'pending_upload', 'origin_device_id', p_dev), tests.hlc(1, p_dev)),
    tests.change('product_details', p_item, '{"price": 10}', tests.hlc(1, p_dev)),
    tests.change('items', p_item, jsonb_build_object('cover_asset_id', p_cover), tests.hlc(2, p_dev)),
    tests.change('note_revisions', p_rev, jsonb_build_object('item_id', p_item, 'device_id', p_dev, 'body_md', 'note'),
      tests.hlc(1, p_dev)),
    tests.change('collections', p_coll, '{"name": "Room", "sort_key": "a0"}', tests.hlc(1, p_dev))))
$$;
grant execute on function pg_temp.library(uuid, uuid, uuid, uuid, text, uuid, uuid) to authenticated;

select tests.act_as_postgres();
insert into storage.objects (bucket_id, name, metadata)
values ('originals', :'a' || '/' || :'sha_a', '{"size": 10}'), ('originals', :'b' || '/' || :'sha_b', '{"size": 10}'),
       ('derived', :'a' || '/' || :'sha_pol', '{"size": 10}');

select tests.act_as('ar_b');
select tests.register_device(:'dev_b', 'mac', '{"name": "B mac"}') as ignored \gset
select pg_temp.library(:'b', :'dev_b', :'item_b', :'cover_b', :'sha_b', :'rev_b', :'coll_b') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('tag_rules', :'rule_b', '{"match_kind": "domain", "match_value": "b.example", "tag": "b"}', tests.hlc(3, :'dev_b')),
  tests.change('item_collections', :'member_b', jsonb_build_object('item_id', :'item_b', 'collection_id', :'coll_b',
    'added_at', now()), tests.hlc(3, :'dev_b')),
  tests.change('reminders', :'rem_b', jsonb_build_object('item_id', :'item_b', 'kind', 'absolute',
    'fire_at_requested', now() + interval '1 day'), tests.hlc(3, :'dev_b')))) as ignored \gset
select public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', :'cover_b')) as ignored \gset
-- B's auction lot that any device of B may check now (WP-3.3).
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', :'lot_b', '{"type": "auction", "captured_by": "mac", "source_url": "https://hibid.com/lot/b"}',
    tests.hlc(4, :'dev_b')),
  tests.change('auction_details', :'lot_b', jsonb_build_object('kind', 'timed', 'refresh_capability', 'unattended',
    'observed_current_bid', 10, 'observed_ends_at', now() + interval '3 days', 'observed_status', 'open',
    'observed_at', now(), 'observed_by', 'capture'), tests.hlc(4, :'dev_b')))) as ignored \gset

select tests.act_as('ar_a');
select tests.register_device(:'dev_a', 'mac') as ignored \gset
select pg_temp.library(:'a', :'dev_a', :'item_a', :'cover_a', :'sha_a', :'rev_a', :'coll_a') as ignored \gset
select public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', :'cover_a')) as ignored \gset

select tests.act_as_postgres();
update public.auction_details set next_refresh_at = now() - interval '1 minute' where id = :'lot_b';
select count(*) as log_b from app_private.change_log where user_id = :'b' \gset

-- ---------------------------------------------------------------------------------------------
-- Client RPCs as user A with user B's ids (24)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('ar_a');
select throws_ok(format($$select tests.push(%L, '[]'::jsonb)$$, :'dev_b'), '22023', null,
  'sync_push naming B''s device is a malformed request');

-- One batch of mixed-owner rows: each names one id of B next to ids of A. Then A's valid change.
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('assets', gen_random_uuid(), jsonb_build_object('item_id', :'item_a', 'role', 'original',
    'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha_b', 'bucket', 'originals',
    'storage_path', :'b' || '/' || :'sha_b', 'state', 'pending_upload', 'origin_device_id', :'dev_a'), tests.hlc(5, :'dev_a')),
  tests.change('item_links', gen_random_uuid(), jsonb_build_object('item_id', :'item_b', 'related_item_id', :'item_a',
    'relation', 'comparable'), tests.hlc(5, :'dev_a')),
  tests.change('note_revisions', gen_random_uuid(), jsonb_build_object('item_id', :'item_b', 'parent_rev_id', :'rev_a',
    'device_id', :'dev_a', 'body_md', 'x'), tests.hlc(5, :'dev_a')),
  tests.change('item_collections', :'member_b', jsonb_build_object('item_id', :'item_a', 'collection_id', :'coll_a',
    'added_at', now()), tests.hlc(5, :'dev_a')),
  tests.change('tag_rules', :'rule_b', '{"enabled": false}', tests.hlc(5, :'dev_a')),
  tests.change('user_settings', :'a', jsonb_build_object('reminder_default_devices', jsonb_build_array(:'dev_a', :'dev_b')),
    tests.hlc(5, :'dev_a')),
  tests.change('reminder_schedule_state', gen_random_uuid(), jsonb_build_object('reminder_id', :'rem_b',
    'device_id', :'dev_a', 'scheduled_rev', 1), tests.hlc(5, :'dev_a')),
  tests.change('product_details', :'item_a', jsonb_build_object('gallery', jsonb_build_array(:'cover_a', :'cover_b')),
    tests.hlc(5, :'dev_a')),
  tests.change('items', :'item_a', '{"title": "Lamp, renamed"}', tests.hlc(5, :'dev_a')))) as mixed \gset
select is(
  array(select (a ->> 'status') || ':' || coalesce(a ->> 'field', '') from jsonb_array_elements(:'mixed'::jsonb -> 'acks') a),
  array['invalid:', 'forbidden_reference:item_id', 'forbidden_reference:item_id', 'forbidden_reference:id',
        'forbidden_reference:id', 'forbidden_reference:reminder_default_devices', 'forbidden_reference:reminder_id',
        'forbidden_reference:gallery', 'applied:'],
  'sync_push refuses every change that names B''s ids, and applies A''s own change in the same batch');

select tests.act_as_postgres();
select is((select count(*) from app_private.change_log where user_id = :'b'), :'log_b'::bigint,
  'B''s rows did not change');
select results_eq(
  format($$select (select count(*) from public.item_links where user_id = %L), (select count(*) from public.assets
    where user_id = %L), (select title from public.items where id = %L), (select enabled from public.tag_rules where id = %L)$$,
    :'a', :'a', :'item_a', :'rule_b'),
  $$values (0::bigint, 1::bigint, 'Lamp, renamed'::text, true)$$,
  'A gained no row from the refused changes; A''s valid change applied');

select tests.act_as('ar_a');
select public.sync_pull(jsonb_build_object('protocol_version', 1, 'since', 0, 'limit', 1000, 'device_id', :'dev_b'))
  as pulled \gset
select is(
  (select count(*) from jsonb_array_elements(:'pulled'::jsonb -> 'changes') c
   where c -> 'row' ->> 'user_id' is distinct from :'a' or c ->> 'id' in (:'item_b', :'dev_b', :'cover_b')),
  0::bigint, 'sync_pull returns only A''s rows');
select public.sync_snapshot(jsonb_build_object('protocol_version', 1, 'limit', 1000, 'device_id', :'dev_b')) as snap \gset
select is(
  (select count(*) from jsonb_array_elements(:'snap'::jsonb -> 'rows') r where r -> 'row' ->> 'user_id' is distinct from :'a'),
  0::bigint, 'sync_snapshot returns only A''s rows');
select tests.act_as_postgres();
select is((select last_pull_seq from public.devices where id = :'dev_b'), null::bigint,
  'a pull that names B''s device does not set its last_pull_seq');

select tests.act_as('ar_a');
select is(tests.register_device(:'dev_b', 'ios', '{"name": "taken"}') ->> 'status', 'forbidden_reference',
  'register_device refuses B''s device id');
select is(
  public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', :'rev_b')) ->> 'field', 'asset_id',
  'asset_mark_uploaded refuses an id of another user''s row');
select results_eq(
  format($$select (r ->> 'status') || ':' || (r ->> 'field') from (select public.asset_mark_uploaded(
    jsonb_build_object('protocol_version', 1, 'asset_id', %L)) as r) x$$, :'cover_b'),
  $$values ('forbidden_reference:asset_id'::text)$$, 'asset_mark_uploaded refuses B''s asset');
select is(
  public.delete_account(jsonb_build_object('protocol_version', 1,
    'confirm_email', :'email_b')) ->> 'status',
  'email_mismatch', 'delete_account refuses B''s email');
select is(
  array(select r ->> 'item_id' from jsonb_array_elements(
    public.search('{"protocol_version": 1, "query": "lamp"}') -> 'results') r),
  array[:'item_a'::text], 'search returns only A''s items');
select is(
  public.search(jsonb_build_object('protocol_version', 1, 'query', 'lamp', 'collection_id', :'coll_b')) -> 'results',
  '[]'::jsonb, 'search with B''s collection id finds nothing');

select public.assistant_log(jsonb_build_object('protocol_version', 2, 'mode', 'tag', 'model', 'm',
  'cost_usd', 0.5, 'target_kind', 'item', 'target_id', :'item_b')) as logged_a \gset
select is((select user_id from public.assistant_calls where id = (:'logged_a'::jsonb ->> 'call_id')::uuid), :'a'::uuid,
  'assistant_log writes the call to the caller''s account, whatever the target id');
select is((public.assistant_log('{"protocol_version": 2, "peek": true}') ->> 'month_usd')::numeric, 0.5::numeric,
  'assistant_log peek counts only the caller''s calls (WP-6.1)');
select is(public.assistant_context(jsonb_build_object('protocol_version', 2, 'scope', 'item', 'item_id', :'item_b'))
  -> 'target', 'null'::jsonb, 'assistant_context with B''s item finds nothing (WP-7.1)');
select is(public.assistant_apply(jsonb_build_object('protocol_version', 2, 'changes', jsonb_build_array(
  jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', 'items', 'id', :'item_b', 'op', 'upsert',
    'fields', '{"budget": 1}'::jsonb)))) -> 'acks' -> 0 ->> 'status', 'forbidden_reference',
  'assistant_apply on B''s item is refused');
select is((select budget from public.items where id = :'item_b'), null, 'and writes nothing');

select throws_ok(format($$select public.refresh_claim(jsonb_build_object('protocol_version', 1, 'device_id', %L))$$,
  :'dev_b'), '22023', null, 'refresh_claim naming B''s device is a malformed request');
select is(
  public.refresh_claim(jsonb_build_object('protocol_version', 1, 'device_id', :'dev_a',
    'item_ids', jsonb_build_array(:'lot_b'), 'force', true)) -> 'items',
  '[]'::jsonb, 'refresh_claim with B''s due auction lot (forced) claims nothing');
select is(
  public.refresh_claim(jsonb_build_object('protocol_version', 1, 'device_id', :'dev_a')) -> 'items',
  '[]'::jsonb, 'an automatic refresh_claim of A does not see B''s due lot');
select is(
  tests.push1(:'dev_a', jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', 'product_details',
    'id', :'item_b', 'op', 'report', 'observation', jsonb_build_object('id', gen_random_uuid(), 'kind', 'visit',
      'status', 'ok', 'observed_at', now(), 'fields', '{"price": 1, "currency": "USD"}'::jsonb))) ->> 'status',
  'forbidden_reference', 'a report on B''s item is refused');
select is(
  tests.push1(:'dev_a', jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', 'auction_details',
    'id', :'lot_b', 'op', 'report', 'observation', jsonb_build_object('id', gen_random_uuid(), 'kind', 'refresh',
      'status', 'ok', 'observed_at', now(), 'fields', '{"current_bid": 999, "currency": "USD"}'::jsonb))) ->> 'status',
  'forbidden_reference', 'a report on B''s auction lot is refused');
-- Bench's trash after an import (0047): the item comes from p_item, the user from auth.uid().
select is(public.trash_item_for_bench(:'item_b') ->> 'status', 'forbidden_reference',
  'trash_item_for_bench refuses B''s item');

select tests.act_as_postgres();
select is((select deleted_at from public.items where id = :'item_b'), null, 'B''s item is not in Trash');
select results_eq(
  format($$select d.name, (select state from public.assets where id = %L),
    (select count(*) from app_private.account_deletions where user_id in (%L, %L)) from public.devices d where d.id = %L$$,
    :'cover_b', :'a', :'b', :'dev_b'),
  $$values ('B mac'::text, 'uploaded'::text, 0::bigint)$$,
  'B''s device, B''s asset and both accounts are unchanged');
select is((select count(*) from app_private.change_log where user_id = :'b'), :'log_b'::bigint,
  'B''s change log is unchanged after every client RPC');
select results_eq(
  format($$select observed_current_bid, (select count(*) from app_private.refresh_leases where item_id = %L)
    from public.auction_details where id = %L$$, :'lot_b', :'lot_b'),
  $$values (10::numeric, 0::bigint)$$, 'B''s lot has no lease and its bid is unchanged');
select tests.act_as_anon();
select throws_ok($$select public.sync_push('{"protocol_version": 1}')$$, '42501', null,
  'anon cannot push (permission denied before any check)');

-- ---------------------------------------------------------------------------------------------
-- Worker RPCs that cross jobs and users (15)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select id as job_a from app_private.jobs where item_id = :'item_a' and kind = 'polish' \gset
select id as job_b from app_private.jobs where item_id = :'item_b' and kind = 'polish' \gset
select tests.act_as_service_role();
select pg_temp.claim('polish', array[:'job_a', :'job_b']::uuid[]) as claims \gset
select :'claims'::jsonb -> :'job_a' as claim_a, :'claims'::jsonb -> :'job_b' as claim_b \gset
select ok(:'claim_a'::jsonb ->> 'claim_token' is not null and :'claim_b'::jsonb ->> 'claim_token' is not null,
  'both polish jobs are claimed');

select is(public.job_heartbeat(jsonb_build_object('job_id', :'job_b', 'claim_token', :'claim_a'::jsonb ->> 'claim_token'))
  ->> 'status', 'superseded', 'job_heartbeat refuses B''s job with A''s claim token');
select is(public.job_complete(jsonb_build_object('job_id', :'job_b', 'claim_token', :'claim_a'::jsonb ->> 'claim_token',
  'input_key', :'claim_b'::jsonb ->> 'input_key', 'outputs', '[]'::jsonb)) ->> 'status', 'superseded',
  'job_complete refuses B''s job with A''s claim token');
select is(public.job_fail(jsonb_build_object('job_id', :'job_b', 'claim_token', :'claim_a'::jsonb ->> 'claim_token',
  'error', 'x', 'retryable', false)) ->> 'status', 'superseded', 'job_fail refuses B''s job with A''s claim token');

-- Outputs of A's job that name B's rows: the asset id of B's cover, and B's asset in A's gallery.
select public.job_complete(jsonb_build_object('job_id', :'job_a', 'claim_token', :'claim_a'::jsonb ->> 'claim_token',
  'input_key', :'claim_a'::jsonb ->> 'input_key', 'outputs', jsonb_build_array(jsonb_build_object('entity', 'assets',
  'id', :'cover_b', 'fields', jsonb_build_object('role', 'polished', 'mime', 'image/png', 'bytes', 10,
  'sha256', :'sha_pol'))))) as out1 \gset
select is(
  (:'out1'::jsonb ->> 'status') || ' ' || (:'out1'::jsonb -> 'error' ->> 'status') || ':' || (:'out1'::jsonb -> 'error' ->> 'field'),
  'invalid forbidden_reference:id', 'job_complete refuses an output asset with B''s asset id');
select public.job_complete(jsonb_build_object('job_id', :'job_a', 'claim_token', :'claim_a'::jsonb ->> 'claim_token',
  'input_key', :'claim_a'::jsonb ->> 'input_key', 'outputs', jsonb_build_array(
    jsonb_build_object('entity', 'assets', 'fields', jsonb_build_object('role', 'polished', 'mime', 'image/png',
      'bytes', 10, 'sha256', :'sha_pol')),
    jsonb_build_object('entity', 'product_details', 'fields', jsonb_build_object('gallery',
      jsonb_build_array(:'cover_a', :'cover_b')))))) as out2 \gset
select is(
  (:'out2'::jsonb ->> 'status') || ' ' || (:'out2'::jsonb -> 'error' ->> 'status') || ':' || (:'out2'::jsonb -> 'error' ->> 'field')
    || ' ' || (:'out2'::jsonb -> 'error' ->> 'index'),
  'invalid forbidden_reference:gallery 1', 'job_complete refuses B''s asset nested in an output of A''s job');

select tests.act_as_postgres();
select results_eq(
  format($$select (select state from app_private.jobs where id = %L), (select claim_token::text from app_private.jobs
    where id = %L), (select state from app_private.jobs where id = %L), (select count(*) from public.assets
    where item_id = %L and role = 'polished'), (select state from public.assets where id = %L)$$,
    :'job_a', :'job_b', :'job_b', :'item_a', :'cover_b'),
  format($$values ('running'::text, %L::text, 'running'::text, 0::bigint, 'uploaded'::text)$$,
    :'claim_b'::jsonb ->> 'claim_token'),
  'refused outputs write nothing: both jobs keep running with their own claims and B''s asset is unchanged');

-- ---------------------------------------------------------------------------------------------
-- The browser's own polish jobs (0026, ADR-0014): A, even holding B's claim token, cannot claim, heartbeat,
-- complete, fail or release B's job; each answers invalid, as for a job that does not exist. On A's own job,
-- polish_complete_mine refuses an asset id that is already an asset, B's or A's own (10)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('ar_a');
select is(public.polish_heartbeat_mine(jsonb_build_object('protocol_version', 1, 'job_id', :'job_b',
  'claim_token', :'claim_b'::jsonb ->> 'claim_token')) ->> 'status', 'invalid',
  'polish_heartbeat_mine refuses B''s job, even with B''s claim token');
select is(public.polish_complete_mine(jsonb_build_object('protocol_version', 1, 'job_id', :'job_b',
  'claim_token', :'claim_b'::jsonb ->> 'claim_token', 'input_key', :'claim_b'::jsonb ->> 'input_key',
  'asset', jsonb_build_object('sha256', :'sha_pol', 'bytes', 10, 'mime', 'image/png', 'width', 1, 'height', 1)))
  ->> 'status', 'invalid', 'polish_complete_mine refuses B''s job, even with B''s claim token');
select is(public.polish_fail_mine(jsonb_build_object('protocol_version', 1, 'job_id', :'job_b',
  'claim_token', :'claim_b'::jsonb ->> 'claim_token', 'error', 'x')) ->> 'status', 'invalid',
  'polish_fail_mine refuses B''s job, even with B''s claim token');
select is(public.polish_fail_mine(jsonb_build_object('protocol_version', 1, 'job_id', :'job_b',
  'claim_token', :'claim_b'::jsonb ->> 'claim_token', 'release', true)) ->> 'status', 'invalid',
  'polish_fail_mine refuses to release B''s job, even with B''s claim token');
select is(public.polish_complete_mine(jsonb_build_object('protocol_version', 1, 'job_id', :'job_a',
  'claim_token', :'claim_a'::jsonb ->> 'claim_token', 'input_key', :'claim_a'::jsonb ->> 'input_key',
  'asset', jsonb_build_object('id', :'cover_b', 'sha256', :'sha_pol', 'bytes', 10, 'mime', 'image/png', 'width', 1,
  'height', 1))) -> 'error' ->> 'field', 'id', 'polish_complete_mine on A''s job refuses B''s asset id');
select is(public.polish_complete_mine(jsonb_build_object('protocol_version', 1, 'job_id', :'job_a',
  'claim_token', :'claim_a'::jsonb ->> 'claim_token', 'input_key', :'claim_a'::jsonb ->> 'input_key',
  'asset', jsonb_build_object('id', :'cover_a', 'sha256', :'sha_pol', 'bytes', 10, 'mime', 'image/png', 'width', 1,
  'height', 1))) -> 'error' ->> 'field', 'id', 'and A''s own cover id, so the cover is not overwritten');
select ok(coalesce(public.polish_claim_mine(jsonb_build_object('protocol_version', 1)) -> 'job' ->> 'job_id', '')
  <> :'job_b', 'polish_claim_mine never hands A B''s job');
select tests.act_as_postgres();
select results_eq(
  format($$select state, claim_token::text, (select count(*) from public.assets where item_id = %L and role = 'polished')
    from app_private.jobs where id = %L$$, :'item_b', :'job_b'),
  format($$values ('running'::text, %L::text, 0::bigint)$$, :'claim_b'::jsonb ->> 'claim_token'),
  'B''s polish job keeps running with its own claim and has no polished asset');
select results_eq(
  format($$select a.id, a.user_id, a.item_id, a.role, a.bucket, a.storage_path, a.job_id from public.assets a
    where a.id in (%L, %L) order by a.user_id = %L$$, :'cover_a', :'cover_b', :'b'),
  format($$values (%L::uuid, %L::uuid, %L::uuid, 'original'::text, 'originals'::text, %L::text, null::uuid),
    (%L, %L, %L, 'original', 'originals', %L, null)$$,
    :'cover_a', :'a', :'item_a', :'a' || '/' || :'sha_a', :'cover_b', :'b', :'item_b', :'b' || '/' || :'sha_b'),
  'both covers are unchanged');
select results_eq(format($$select state, claim_token::text from app_private.jobs where id = %L$$, :'job_a'),
  format($$values ('running'::text, %L::text)$$, :'claim_a'::jsonb ->> 'claim_token'),
  'and A''s job still runs with its claim');

-- The fal call log (0045, ADR-0021): A cannot begin a cut-out of B's job with B's claim token, nor end B's call (3).
select tests.act_as('ar_b');
select public.polish_cutout_begin_mine(jsonb_build_object('protocol_version', 1, 'job_id', :'job_b',
  'claim_token', :'claim_b'::jsonb ->> 'claim_token')) ->> 'call_id' as call_b \gset
select tests.act_as('ar_a');
select is(public.polish_cutout_begin_mine(jsonb_build_object('protocol_version', 1, 'job_id', :'job_b',
  'claim_token', :'claim_b'::jsonb ->> 'claim_token')) ->> 'status', 'invalid',
  'polish_cutout_begin_mine refuses B''s job, even with B''s claim token');
select is(public.polish_cutout_end_mine(jsonb_build_object('protocol_version', 1, 'call_id', :'call_b',
  'outcome', 'ok', 'ms', 1)) ->> 'status', 'invalid', 'polish_cutout_end_mine refuses B''s call');
select tests.act_as_postgres();
select results_eq(format($$select user_id, outcome from app_private.cutout_calls where user_id in (%L, %L)$$, :'a', :'b'),
  format($$values (%L::uuid, null::text)$$, :'b'), 'B''s call is unchanged and A recorded none');

-- send-apns results (WP-3.4): the user comes from the delivery row. B's delivery named with A's device changes
-- neither the delivery nor A's token.
select tests.act_as('ar_a');
select tests.register_device(:'dev_a', 'mac', '{"apns_token": "tok-ar-a", "apns_env": "development",
  "apns_topic": "com.saver.mac"}') as ignored \gset
select tests.act_as_postgres();
select app_private.reminder_delivery_add(:'b', :'rem_b', 1, :'dev_b', 'apns_alert', 'queued') as del_b \gset
select tests.act_as_service_role();
select is(public.apns_record_results(jsonb_build_object('results', jsonb_build_array(jsonb_build_object(
  'delivery_id', :'del_b', 'device_id', :'dev_a', 'state', 'failed', 'error', '410 Unregistered', 'clear_token', true,
  'apns_token', 'tok-ar-a')))), '{"updated": 0}'::jsonb,
  'apns_record_results refuses B''s delivery named with A''s device');
select tests.act_as_postgres();
select results_eq(
  format($$select (select state from public.reminder_deliveries where id = %L),
    (select apns_token from public.devices where id = %L)$$, :'del_b', :'dev_a'),
  $$values ('queued'::text, 'tok-ar-a'::text)$$, 'B''s delivery stays queued and A''s token stays');

-- Web Push (WP-10.26): a browser removes only its own subscription; the Edge Function records an alert only for
-- the subscription's own user.
select tests.act_as('ar_a');
select public.push_subscribe(jsonb_build_object('protocol_version', 1, 'endpoint',
  'https://fcm.googleapis.com/fcm/send/ar-a', 'p256dh', repeat('B', 87), 'auth', repeat('x', 22))) as ignored \gset
select tests.act_as('ar_b');
select is(public.push_unsubscribe(jsonb_build_object('protocol_version', 1, 'endpoint',
  'https://fcm.googleapis.com/fcm/send/ar-a')) ->> 'removed', '0', 'push_unsubscribe leaves A''s subscription to B');
select public.push_subscribe(jsonb_build_object('protocol_version', 1, 'endpoint',
  'https://fcm.googleapis.com/fcm/send/ar-b', 'p256dh', repeat('B', 87), 'auth', repeat('x', 22))) as ignored \gset
select tests.act_as_postgres();
select id as push_b from app_private.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/ar-b' \gset
select tests.act_as_service_role();
select is(public.auction_alerts_record(jsonb_build_object('results', jsonb_build_array(jsonb_build_object(
  'subscription_id', :'push_b', 'status', 'sent', 'alerts', jsonb_build_array(jsonb_build_object(
  'item_id', :'item_a', 'threshold', 600, 'ends_at', now())))))) -> 'recorded', '0'::jsonb,
  'auction_alerts_record refuses A''s item with B''s subscription');
select tests.act_as_postgres();

-- Account deletion steps take {job_id, claim_token} of the running purge_account job; the user comes from the job.
select tests.act_as('ar_a');
select public.delete_account(jsonb_build_object('protocol_version', 1,
  'confirm_email', :'email_a')) as ignored \gset
select tests.act_as('ar_b');
select public.delete_account(jsonb_build_object('protocol_version', 1,
  'confirm_email', :'email_b')) as ignored \gset
select tests.act_as_postgres();
select id as purge_a from app_private.jobs where user_id = :'a' and kind = 'purge_account' \gset
select id as purge_b from app_private.jobs where user_id = :'b' and kind = 'purge_account' \gset
select tests.act_as_service_role();
select pg_temp.claim('maintenance', array[:'purge_a', :'purge_b']::uuid[]) as claims \gset
select :'claims'::jsonb -> :'purge_a' ->> 'claim_token' as tok_a, :'claims'::jsonb -> :'purge_b' ->> 'claim_token' as tok_b \gset

select is(public.account_deletion_next(jsonb_build_object('job_id', :'purge_a', 'claim_token', :'tok_b')) ->> 'status',
  'superseded', 'account_deletion_next refuses A''s job with B''s claim token');
select is(public.account_deletion_update(jsonb_build_object('job_id', :'purge_a', 'claim_token', :'tok_b',
  'state', 'storage')) ->> 'status', 'superseded', 'account_deletion_update refuses A''s job with B''s claim token');
select is(public.purge_account_rows(jsonb_build_object('job_id', :'purge_a', 'claim_token', :'tok_b')) ->> 'status',
  'superseded', 'purge_account_rows refuses A''s job with B''s claim token');
select is(public.account_deletion_next(jsonb_build_object('job_id', :'job_a', 'claim_token',
  :'claim_a'::jsonb ->> 'claim_token')) ->> 'status', 'superseded',
  'account_deletion_next refuses a job that is not purge_account');
select is(public.account_deletion_next(jsonb_build_object('job_id', :'purge_b', 'claim_token', :'tok_b')) -> 'deletion'
  ->> 'user_id', :'b', 'the deletion the steps act on is the job''s user');

select tests.act_as_postgres();
select results_eq(
  format($$select (select state from app_private.account_deletions where user_id = %L),
    (select count(*) from public.items where user_id = %L)$$, :'a', :'a'),
  $$values ('requested'::text, 1::bigint)$$, 'A''s deletion did not move and A''s rows are still there');

select * from finish();
rollback;
