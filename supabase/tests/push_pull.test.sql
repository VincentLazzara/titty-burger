-- pgtap:push_pull (WP-0.5a): receipts and replay, gap-free seq per user, change_log, last-writer-wins,
-- delete, pull pages and cursors, purge entries, silent device fields, register_device.
begin;
select plan(43);

select tests.create_user('pp_a') as a \gset
select tests.create_user('pp_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_a2, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as item1, gen_random_uuid() as item2, gen_random_uuid() as item3,
       gen_random_uuid() as coll1, gen_random_uuid() as ic1, gen_random_uuid() as rem1,
       gen_random_uuid() as rss1, gen_random_uuid() as ccid1 \gset

-- ---------------------------------------------------------------------------------------------
-- register_device
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pp_a');
select tests.register_device(:'dev_a', 'mac', '{"name": "Mac", "apns_token": "pp-token-a"}') as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'register_device creates the device');
select is((:'r'::jsonb ->> 'seq')::bigint, 1::bigint, 'the first change of a user gets seq 1');
select is(:'r'::jsonb -> 'device' ->> 'apns_token', 'pp-token-a', 'register_device returns the device row');
select is(
  (tests.register_device(:'dev_a', 'mac', '{"name": "Mac", "apns_token": "pp-token-a"}') ->> 'seq')::bigint,
  1::bigint, 'registering again with the same values assigns no seq');

-- ---------------------------------------------------------------------------------------------
-- Push, receipts, replay
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "image", "captured_by": "mac", "title": "Lamp"}',
               tests.hlc(1, :'dev_a'), 'upsert', :'ccid1'))) as r \gset
select is(:'r'::jsonb -> 'acks' -> 0 ->> 'status', 'applied', 'a create is applied');
select is((:'r'::jsonb -> 'acks' -> 0 ->> 'seq')::bigint, 2::bigint, 'the create gets the next seq');
select is(:'r'::jsonb -> 'acks' -> 0 ->> 'client_change_id', :'ccid1', 'the ack names the client_change_id');
select ok(:'r'::jsonb ? 'server_time' and (:'r'::jsonb ->> 'full_resync_required')::boolean = false,
  'the response carries server_time and full_resync_required');

select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "image", "captured_by": "mac", "title": "Lamp"}',
               tests.hlc(1, :'dev_a'), 'upsert', :'ccid1'))) as r \gset
select is(:'r'::jsonb -> 'acks' -> 0 ->> 'status', 'already_applied', 'a replay returns already_applied');
select is((:'r'::jsonb -> 'acks' -> 0 ->> 'seq')::bigint, 2::bigint, 'a replay returns the original seq');

-- A batch applies in order; a failed change takes no seq.
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item1', '{"title": "Lamp, brass"}', tests.hlc(2, :'dev_a')),
  tests.change('collections', :'coll1', '{"name": "Lights", "sort_key": "a0"}', tests.hlc(3, :'dev_a')),
  tests.change('item_collections', :'ic1',
    jsonb_build_object('item_id', :'item1', 'collection_id', :'coll1', 'added_at', now()), tests.hlc(4, :'dev_a')),
  tests.change('no_such_entity', gen_random_uuid(), '{"x": 1}', tests.hlc(5, :'dev_a')),
  tests.change('items', :'item2', '{"type": "note", "captured_by": "mac"}', tests.hlc(6, :'dev_a'))
)) as r \gset
select is(
  array(select a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a),
  array['applied', 'applied', 'applied', 'invalid', 'applied'], 'acks come back in batch order');
select is(
  array(select (a ->> 'seq')::bigint from jsonb_array_elements(:'r'::jsonb -> 'acks') a),
  array[3, 4, 5, null, 6]::bigint[], 'one seq per changed row, none for the failed change');

-- User B writes in between; each user has their own sequence.
select tests.act_as('pp_b');
select tests.register_device(:'dev_b', 'ios') as r \gset
select is((:'r'::jsonb ->> 'seq')::bigint, 1::bigint, 'another user starts at seq 1');
select tests.push1(:'dev_b', tests.change('items', gen_random_uuid(), '{"type": "link", "captured_by": "ios"}',
  tests.hlc(1, :'dev_b'))) as r \gset
select is((:'r'::jsonb ->> 'seq')::bigint, 2::bigint, 'user B seq continues in its own sequence');

select tests.act_as('pp_a');
select tests.push1(:'dev_a', tests.change('items', :'item3', '{"type": "bookmark", "captured_by": "mac"}',
  tests.hlc(7, :'dev_a'))) as r \gset
select is((:'r'::jsonb ->> 'seq')::bigint, 7::bigint, 'user A seq is not affected by user B');

-- ---------------------------------------------------------------------------------------------
-- Last-writer-wins and convergence
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'dev_a', tests.change('items', :'item1', '{"title": "Old title"}', tests.hlc(0, :'dev_a'))) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'an older edit is acknowledged');
select is((:'r'::jsonb ->> 'seq')::bigint, 3::bigint, 'an older edit changes nothing and returns the row seq');
select is((select title from public.items where id = :'item1'), 'Lamp, brass', 'the newer title stays');

-- The same create arriving again under a new client_change_id merges into the same row.
select tests.push1(:'dev_a', tests.change('items', :'item1', '{"type": "image", "captured_by": "mac", "title": "Lamp"}',
  tests.hlc(1, :'dev_a'))) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'a repeated create is applied without a duplicate');
select is((select count(*) from public.items where id = :'item1'), 1::bigint, 'one row for the repeated create');
select is((select title from public.items where id = :'item1'), 'Lamp, brass', 'the repeated create does not undo a newer edit');

-- Two devices of the same user edit the same field; the higher hlc wins in either arrival order.
select tests.register_device(:'dev_a2', 'ios') is not null as ok \gset
select tests.push1(:'dev_a2', tests.change('items', :'item3', '{"title": "From iPhone"}', tests.hlc(20, :'dev_a2'))) as ignored \gset
select tests.push1(:'dev_a', tests.change('items', :'item3', '{"title": "From Mac"}', tests.hlc(19, :'dev_a'))) as ignored \gset
select is((select title from public.items where id = :'item3'), 'From iPhone', 'the higher hlc wins when it arrives first');
select tests.push1(:'dev_a', tests.change('items', :'item2', '{"title": "From Mac"}', tests.hlc(19, :'dev_a'))) as ignored \gset
select tests.push1(:'dev_a2', tests.change('items', :'item2', '{"title": "From iPhone"}', tests.hlc(20, :'dev_a2'))) as ignored \gset
select is((select title from public.items where id = :'item2'), 'From iPhone', 'the higher hlc wins when it arrives last');

-- ---------------------------------------------------------------------------------------------
-- Delete
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'dev_a', tests.change('items', :'item3', null, tests.hlc(30, :'dev_a'), 'delete')) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'a delete is applied');
select isnt((select deleted_at from public.items where id = :'item3'), null, 'a delete sets deleted_at');
select tests.push1(:'dev_a2', tests.change('items', :'item3', '{"title": "Edited offline"}', tests.hlc(31, :'dev_a2'))) as ignored \gset
select results_eq(
  format('select title, deleted_at is not null from public.items where id = %L', :'item3'),
  $$values ('Edited offline'::text, true)$$, 'an edit applies to the deleted row and keeps it deleted');

-- ---------------------------------------------------------------------------------------------
-- change_log and gap-free seq (read as postgres)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select is(
  (select array_agg(seq order by seq) from app_private.change_log where user_id = :'a'),
  (select array_agg(s) from generate_series(1::bigint,
     (select max(seq) from app_private.change_log where user_id = :'a')) s),
  'user A seq is gap-free and ordered');
select is(
  (select next_seq - 1 from app_private.sync_counters where user_id = :'a'),
  (select max(seq) from app_private.change_log where user_id = :'a'), 'next_seq follows the last logged seq');
select results_eq(
  format('select entity, op, actor from app_private.change_log where user_id = %L and seq = 2', :'a'),
  format($$values ('items'::text, 'upsert'::text, 'device:%s'::text)$$, :'dev_a'),
  'change_log records entity, op and the device actor');
select is(
  (select count(*) from app_private.change_receipts where user_id = :'a' and status = 'applied'),
  (select count(*) from app_private.change_receipts where user_id = :'a'), 'receipts exist only for applied changes');

-- A hard-deleted child row (as a purge does in 0.5d) reaches pull as op purge.
select app_private.lock_user(:'a') is not null as ok \gset
delete from public.item_collections where id = :'ic1';
select app_private.log_change(:'a', app_private.next_seq(:'a'), 'item_collections', :'ic1', 'purge', 'system');

-- ---------------------------------------------------------------------------------------------
-- Pull
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pp_a');
select public.sync_pull('{"protocol_version": 1, "since": 0, "limit": 3}') as p1 \gset
-- Seqs 1-3: the device, the item1 create and the item1 edit, which collapse into one change.
select is(
  array(select c ->> 'entity' || ':' || (c ->> 'seq') from jsonb_array_elements(:'p1'::jsonb -> 'changes') c),
  array['devices:1', 'items:3'], 'a page reads limit log entries and keeps the newest entry per row');
select is((:'p1'::jsonb ->> 'cursor')::bigint, 3::bigint, 'the cursor is the last seq of the page');
select is((:'p1'::jsonb ->> 'has_more')::boolean, true, 'has_more is true when entries remain');

-- Walk every page from 0 and collect the newest state per row.
create temp table pulled (seq bigint, entity text, id uuid, op text, row jsonb) on commit drop;
grant all on pulled to authenticated;
do $$
declare
  v_since bigint := 0;
  v_page jsonb;
begin
  loop
    v_page := public.sync_pull(jsonb_build_object('protocol_version', 1, 'since', v_since, 'limit', 4));
    insert into pulled select (c ->> 'seq')::bigint, c ->> 'entity', (c ->> 'id')::uuid, c ->> 'op', c -> 'row'
      from jsonb_array_elements(v_page -> 'changes') c;
    v_since := (v_page ->> 'cursor')::bigint;
    exit when not (v_page ->> 'has_more')::boolean;
  end loop;
end;
$$;
select is(
  (select array_agg(distinct (row ->> 'user_id')::uuid) from pulled where row is not null),
  array[:'a'::uuid], 'pull returns only the caller''s rows');
select is(
  (select row ->> 'title' from pulled where id = :'item1' order by seq desc limit 1), 'Lamp, brass',
  'pull returns the current state of a row');
select is(
  (select op from pulled where id = :'ic1' order by seq desc limit 1), 'purge',
  'a hard-deleted row is pulled as op purge');
select ok(
  not exists (select 1 from pulled where row ? 'search'), 'pull rows do not carry the search column');

-- Several log entries for one row inside one page become one change with the highest seq.
select public.sync_pull('{"protocol_version": 1, "since": 0, "limit": 1000}') as pall \gset
select is(
  (select count(*) from jsonb_array_elements(:'pall'::jsonb -> 'changes') c where c ->> 'id' = :'item1'),
  1::bigint, 'a row changed several times appears once per page');

-- reminder_schedule_state is push-only.
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('reminders', :'rem1', jsonb_build_object('item_id', :'item1', 'kind', 'absolute',
    'fire_at_requested', now() + interval '1 day'), tests.hlc(40, :'dev_a')),
  tests.change('reminder_schedule_state', :'rss1', jsonb_build_object('reminder_id', :'rem1',
    'device_id', :'dev_a', 'scheduled_rev', 1), tests.hlc(41, :'dev_a')))) as ignored \gset
select public.sync_pull('{"protocol_version": 1, "since": 0, "limit": 1000}') as pall \gset
select ok(
  exists (select 1 from jsonb_array_elements(:'pall'::jsonb -> 'changes') c where c ->> 'id' = :'rem1')
  and not exists (select 1 from jsonb_array_elements(:'pall'::jsonb -> 'changes') c
                  where c ->> 'entity' = 'reminder_schedule_state'),
  'pull skips reminder_schedule_state');

-- ---------------------------------------------------------------------------------------------
-- Silent device fields and the APNs token move
-- ---------------------------------------------------------------------------------------------

select public.sync_pull(jsonb_build_object('protocol_version', 1, 'since', 0, 'limit', 1000,
  'device_id', :'dev_a')) as pall \gset
select results_eq(
  format('select last_pull_seq, last_seen_at is not null, seq from public.devices where id = %L', :'dev_a'),
  format('values (%s::bigint, true, 1::bigint)', :'pall'::jsonb ->> 'cursor'),
  'pull updates last_pull_seq and last_seen_at without a seq');

select tests.act_as('pp_b');
select tests.register_device(:'dev_b', 'ios', '{"apns_token": "pp-token-a"}') as r \gset
select is(:'r'::jsonb -> 'device' ->> 'apns_token', 'pp-token-a', 'register_device takes the token for user B');
select tests.act_as_postgres();
select is((select apns_token from public.devices where id = :'dev_a'), null, 'the token is removed from user A''s device');
select results_eq(
  format($$select entity, entity_id, actor from app_private.change_log
           where user_id = %L order by seq desc limit 1$$, :'a'),
  format($$values ('devices'::text, %L::uuid, 'system'::text)$$, :'dev_a'),
  'user A gets a seq for the token removal, so its devices pull it');

select * from finish();
rollback;
