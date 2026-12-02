-- pgtap:trash_for_bench (WP-10.69, 0047): Bench's "Move to Saver's Trash" after an import. trash_item_for_bench
-- refuses anon, another user's item and a missing item, and writes nothing then; on the user's item it is the
-- delete op sync_push applies (system actor, one seq, one change_log row), cancels the item's open jobs and
-- broadcasts the seq; every device pulls the deleted row; a second call is a no-op; a device's later restore wins.
begin;
select plan(24);

select tests.create_user('tb_a') as a \gset
select tests.create_user('tb_b') as b \gset
select gen_random_uuid() as dev1, gen_random_uuid() as dev2, gen_random_uuid() as dev_b,
       gen_random_uuid() as item, gen_random_uuid() as cover, gen_random_uuid() as item_b \gset
select encode(sha256('tb-a'::bytea), 'hex') as sha \gset

-- Broadcasts are recorded here (realtime.send needs the Realtime server's partitions; 0013 is a thin wrapper).
create temp table sent (uid uuid, seq bigint);
grant all on table pg_temp.sent to authenticated;
create or replace function app_private.broadcast(p_uid uuid, p_seq bigint) returns void
language sql
set search_path = ''
as $$
  insert into pg_temp.sent values (p_uid, p_seq)
$$;

select tests.act_as('tb_b');
select tests.register_device(:'dev_b', 'mac') as ignored \gset
select tests.push1(:'dev_b', tests.change('items', :'item_b', '{"type": "image", "captured_by": "mac", "title": "B"}',
  tests.hlc(1, :'dev_b'))) as ignored \gset

-- A: a product with a cover (its polish job opens), on two devices.
select tests.act_as('tb_a');
select tests.register_device(:'dev1', 'mac') as ignored \gset
select tests.register_device(:'dev2', 'ios') as ignored \gset
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'item', '{"type": "product", "captured_by": "mac", "title": "Desk"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'cover', jsonb_build_object('item_id', :'item', 'role', 'original', 'acquisition', 'page_local',
    'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha', 'bucket', 'originals', 'storage_path', :'a' || '/' || :'sha',
    'state', 'pending_upload', 'origin_device_id', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('product_details', :'item', '{"price": 10}', tests.hlc(1, :'dev1')),
  tests.change('items', :'item', jsonb_build_object('cover_asset_id', :'cover'), tests.hlc(2, :'dev1')))) as ignored \gset
select public.sync_pull('{"protocol_version": 1, "since": 0, "limit": 1000}') ->> 'cursor' as cursor0 \gset

select tests.act_as_postgres();
select seq as seq0 from public.items where id = :'item' \gset
select next_seq as next0 from app_private.sync_counters where user_id = :'a' \gset
select ok((select count(*) > 0 from app_private.jobs where item_id = :'item'
           and state in ('waiting_for_input', 'queued', 'running')), 'setup: the product has an open job');

-- ---------------------------------------------------------------------------------------------
-- Grants and refusals (9)
-- ---------------------------------------------------------------------------------------------

select ok(has_function_privilege('authenticated', 'public.trash_item_for_bench(uuid)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.trash_item_for_bench(uuid)', 'EXECUTE')
          and not has_function_privilege('service_role', 'public.trash_item_for_bench(uuid)', 'EXECUTE'),
  'only authenticated may call it');
select ok((select p.prosecdef and p.proconfig @> array['search_path=""', 'statement_timeout=30s']
           from pg_proc p where p.oid = 'public.trash_item_for_bench(uuid)'::regprocedure),
  'it is SECURITY DEFINER with an empty search_path and a 30 s timeout');

select tests.act_as_anon();
select throws_ok(format('select public.trash_item_for_bench(%L)', :'item'), '42501', null, 'anon cannot call it');

select tests.act_as('tb_b');
select is(public.trash_item_for_bench(:'item') ->> 'status', 'forbidden_reference', 'B cannot trash A''s item');
select is(public.trash_item_for_bench(gen_random_uuid()) ->> 'status', 'forbidden_reference',
  'a missing item answers the same');
select throws_ok('select public.trash_item_for_bench(null)', '22023', null, 'a null id is a bad request');

select tests.act_as_postgres();
select results_eq(format($$select deleted_at is null, seq from public.items where id = %L$$, :'item'),
  format($$values (true, %s::bigint)$$, :'seq0'), 'A''s item is untouched');
select is((select next_seq from app_private.sync_counters where user_id = :'a'), :'next0'::bigint,
  'A took no seq');
select is((select count(*)::int from pg_temp.sent where uid = :'a' and seq >= :'next0'::bigint), 0,
  'nothing was broadcast to A');

-- ---------------------------------------------------------------------------------------------
-- The trash (8)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('tb_a');
select public.trash_item_for_bench(:'item') as r1 \gset
select is(:'r1'::jsonb ->> 'status', 'applied', 'A trashes the item');
select ok((:'r1'::jsonb ->> 'changed')::boolean and (:'r1'::jsonb ->> 'seq')::bigint > :'seq0'::bigint
          and :'r1'::jsonb ->> 'deleted_at' is not null, 'the answer has changed, a new seq and deleted_at');

select tests.act_as_postgres();
select results_eq(
  format($$select deleted_at is not null, purged_at is null, seq, field_versions ->> 'deleted_at' like '%%:server'
           from public.items where id = %L$$, :'item'),
  format($$values (true, true, %s::bigint, true)$$, :'r1'::jsonb ->> 'seq'),
  'the item is in Trash (not purged) with that seq and a server version');
select results_eq(
  format($$select seq, entity, op, actor from app_private.change_log where user_id = %L and seq >= %s order by seq$$,
    :'a', :'next0'),
  format($$values (%s::bigint, 'items'::text, 'upsert'::text, 'system'::text)$$, :'r1'::jsonb ->> 'seq'),
  'one change_log row, as sync_push''s delete writes, by the system actor');
select is((select next_seq from app_private.sync_counters where user_id = :'a'), :'next0'::bigint + 1,
  'the trash took exactly one seq');
select is((select count(*)::int from app_private.jobs where item_id = :'item'
           and state in ('waiting_for_input', 'queued', 'running')), 0, 'the item''s open jobs are cancelled');
select results_eq(format($$select seq from pg_temp.sent where uid = %L and seq >= %s$$, :'a', :'next0'),
  format($$values (%s::bigint)$$, :'r1'::jsonb ->> 'seq'), 'the seq is broadcast to A, once');

select tests.act_as('tb_a');
select is(
  (select c -> 'row' ->> 'deleted_at' is not null from jsonb_array_elements(public.sync_pull(jsonb_build_object(
     'protocol_version', 1, 'since', :'cursor0'::bigint, 'device_id', :'dev2')) -> 'changes') c
   where c ->> 'entity' = 'items' and c ->> 'id' = :'item'),
  true, 'the other device pulls the item with deleted_at');

-- ---------------------------------------------------------------------------------------------
-- Idempotent; a later restore from a device wins (6)
-- ---------------------------------------------------------------------------------------------

select public.trash_item_for_bench(:'item') as r2 \gset
select results_eq(
  format($$select %L::jsonb ->> 'status', (%L::jsonb ->> 'changed')::boolean, (%L::jsonb ->> 'seq')::bigint$$,
    :'r2', :'r2', :'r2'),
  format($$values ('applied'::text, false, %s::bigint)$$, :'r1'::jsonb ->> 'seq'),
  'a second call answers applied, unchanged, with the same seq');
select tests.act_as_postgres();
select is((select next_seq from app_private.sync_counters where user_id = :'a'), :'next0'::bigint + 1,
  'the second call took no seq');
select is((select count(*)::int from app_private.change_log where user_id = :'a' and seq >= :'next0'::bigint), 1,
  'and wrote no change_log row');
select is((select count(*)::int from pg_temp.sent where uid = :'a' and seq >= :'next0'::bigint), 1,
  'and broadcast nothing more');

select tests.act_as('tb_a');
select is(tests.push1(:'dev2', tests.change('items', :'item', null, tests.hlc(1, :'dev2', 60000), 'restore'))
  ->> 'status', 'applied', 'the iPhone restores it from Trash later');
select tests.act_as_postgres();
select is((select deleted_at is null from public.items where id = :'item'), true, 'the restore wins');

select * from finish();
rollback;
