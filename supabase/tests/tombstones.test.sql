-- pgtap:tombstones (WP-0.5d, docs/dev-plan/02 §3, §7, §9): delete beats a concurrent edit and the edit travels into
-- Trash; restore is last-writer-wins with delete; purge ("Delete now" and the 30-day Trash sweep) hard-deletes the
-- children with change_log op purge and keeps the item as a tombstone; after purge, edits get target_deleted and
-- restores get purged.
begin;
select plan(42);

select tests.create_user('ts_a') as a \gset
select gen_random_uuid() as dev1, gen_random_uuid() as dev2 \gset
select gen_random_uuid() as item_d, gen_random_uuid() as item1, gen_random_uuid() as item2,
       gen_random_uuid() as item3, gen_random_uuid() as item4, gen_random_uuid() as item5,
       gen_random_uuid() as coll1, gen_random_uuid() as asset1, gen_random_uuid() as tag1, gen_random_uuid() as ic1,
       gen_random_uuid() as rev1, gen_random_uuid() as rem1, gen_random_uuid() as link1 \gset
select encode(sha256('ts-a'::bytea), 'hex') as sha1 \gset

create function pg_temp.item(p_id uuid) returns text
language sql
as $$
  select coalesce(title, '<null>') || ' | deleted ' || (deleted_at is not null) || ' | purged ' || (purged_at is not null)
  from public.items where id = p_id
$$;
grant execute on function pg_temp.item(uuid) to authenticated;

select tests.act_as('ts_a');
select tests.register_device(:'dev1', 'mac') as ignored \gset
select tests.register_device(:'dev2', 'ios') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Delete beats a concurrent edit; the edit is applied to the deleted row (TEST-19)
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'dev1', tests.change('items', :'item_d', '{"type": "image", "captured_by": "mac", "title": "Lamp"}',
  tests.hlc(1, :'dev1'))) as ignored \gset
select is(tests.push1(:'dev1', tests.change('items', :'item_d', null, tests.hlc(10, :'dev1'), 'delete')) ->> 'status',
  'applied', 'mac deletes the item');
select is(tests.push1(:'dev2', tests.change('items', :'item_d', '{"title": "Lamp, edited"}', tests.hlc(20, :'dev2')))
  ->> 'status', 'applied', 'an offline edit with a newer version is applied');
select is(pg_temp.item(:'item_d'), 'Lamp, edited | deleted true | purged false',
  'the item stays deleted and carries the edit into Trash');
select is(tests.push1(:'dev2', tests.change('items', :'item_d', '{"favorite": true}', tests.hlc(5, :'dev2'))) ->> 'status',
  'applied', 'an edit with a version older than the delete is applied too');
select ok((select favorite and deleted_at is not null from public.items where id = :'item_d'),
  'edits never clear deleted_at');
select is(
  (select c -> 'row' ->> 'title' from jsonb_array_elements(
     public.sync_pull('{"protocol_version": 1, "since": 0}') -> 'changes') c where c ->> 'id' = :'item_d'),
  'Lamp, edited', 'a pull delivers the deleted row with the edit');

-- ---------------------------------------------------------------------------------------------
-- Restore: last-writer-wins between delete and restore
-- ---------------------------------------------------------------------------------------------

select seq as seq_d from public.items where id = :'item_d' \gset
select is(tests.push1(:'dev2', tests.change('items', :'item_d', null, tests.hlc(2, :'dev2'), 'restore')) ->> 'seq',
  :'seq_d', 'a restore older than the delete changes nothing');
select is(pg_temp.item(:'item_d'), 'Lamp, edited | deleted true | purged false', 'the item is still in Trash');
select is(tests.push1(:'dev2', tests.change('items', :'item_d', null, tests.hlc(30, :'dev2'), 'restore')) ->> 'status',
  'applied', 'a newer restore is applied');
select is(pg_temp.item(:'item_d'), 'Lamp, edited | deleted false | purged false', 'the restore brings the item back');
select ok((select (seq > :'seq_d'::bigint) from public.items where id = :'item_d'), 'the restore takes a new seq');
select is(tests.push1(:'dev1', tests.change('items', :'item_d', null, tests.hlc(25, :'dev1'), 'delete')) ->> 'status',
  'applied', 'a delete older than the restore is acknowledged');
select is(pg_temp.item(:'item_d'), 'Lamp, edited | deleted false | purged false', 'the older delete loses');

-- ---------------------------------------------------------------------------------------------
-- "Delete now": op purge
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "product", "captured_by": "mac", "title": "Chair",
    "source_url": "https://shop.example/chair", "source_domain": "shop.example"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'item2', '{"type": "image", "captured_by": "mac", "title": "Other"}', tests.hlc(1, :'dev1')),
  tests.change('collections', :'coll1', '{"name": "Living room", "sort_key": "a0"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'asset1', jsonb_build_object('item_id', :'item1', 'role', 'original',
    'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha1', 'bucket', 'originals',
    'storage_path', :'a' || '/' || :'sha1', 'state', 'pending_upload', 'origin_device_id', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('item_tags', :'tag1', jsonb_build_object('item_id', :'item1', 'tag', 'Wood', 'source', 'user',
    'added_at', now()), tests.hlc(1, :'dev1')),
  tests.change('item_collections', :'ic1', jsonb_build_object('item_id', :'item1', 'collection_id', :'coll1',
    'added_at', now()), tests.hlc(1, :'dev1')),
  tests.change('note_revisions', :'rev1', jsonb_build_object('item_id', :'item1', 'device_id', :'dev1',
    'body_md', 'Nice chair'), tests.hlc(1, :'dev1')),
  tests.change('reminders', :'rem1', jsonb_build_object('item_id', :'item1', 'kind', 'absolute',
    'fire_at_requested', now() + interval '1 day'), tests.hlc(1, :'dev1')),
  tests.change('product_details', :'item1', '{"price": 120}', tests.hlc(1, :'dev1')),
  tests.change('item_links', :'link1', jsonb_build_object('item_id', :'item2', 'related_item_id', :'item1',
    'relation', 'comparable'), tests.hlc(1, :'dev1')),
  tests.change('items', :'item1', jsonb_build_object('cover_asset_id', :'asset1'), tests.hlc(2, :'dev1'))
)) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied'],
  'an item with an asset, tag, membership, note, reminder, details and an incoming comparison is created');
select is((select body_md from public.items where id = :'item1'), 'Nice chair', 'the note gives the item body');

select tests.act_as_postgres();
select next_seq - 1 as before_purge from app_private.sync_counters where user_id = :'a' \gset
select tests.act_as('ts_a');
select tests.push1(:'dev2', tests.change('items', :'item1', null, null, 'purge')) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', '"Delete now" is applied');
select is(pg_temp.item(:'item1'), '<null> | deleted true | purged true', 'the item is deleted and purged at once');
select results_eq(
  format('select source_url, source_domain, body_md, cover_asset_id, conflict from public.items where id = %L', :'item1'),
  $$values (null::text, null::text, null::text, null::uuid, false)$$, 'the content columns are nulled');
select is(
  (select count(*) from public.assets where item_id = :'item1')
  + (select count(*) from public.item_tags where item_id = :'item1')
  + (select count(*) from public.item_collections where item_id = :'item1')
  + (select count(*) from public.note_revisions where item_id = :'item1')
  + (select count(*) from public.reminders where item_id = :'item1')
  + (select count(*) from public.product_details where id = :'item1')
  + (select count(*) from public.item_links where related_item_id = :'item1'),
  0::bigint, 'every child row is hard-deleted, also a comparison that points at the item');
select ok(exists (select 1 from public.collections where id = :'coll1')
  and exists (select 1 from public.items where id = :'item2' and purged_at is null),
  'the collection and the other item stay');

select tests.act_as_postgres();
select is(
  array(select entity_id from app_private.change_log
        where user_id = :'a' and op = 'purge' and seq > :'before_purge'::bigint order by entity_id),
  array(select unnest(array[:'asset1', :'tag1', :'ic1', :'rev1', :'rem1', :'item1', :'link1']::uuid[]) order by 1),
  'each child gets a change_log entry with op purge');
select is(
  (select max(seq) from app_private.change_log where user_id = :'a' and op = 'purge'),
  (:'r'::jsonb ->> 'seq')::bigint - 1, 'the item tombstone takes the last seq, above the purge entries');
select is((select actor from app_private.change_log where user_id = :'a' and seq = (:'r'::jsonb ->> 'seq')::bigint),
  'device:' || :'dev2', 'the purge is logged with the device as actor');

select tests.act_as('ts_a');
select public.sync_pull(jsonb_build_object('protocol_version', 1, 'since', :'before_purge'::bigint)) as pull \gset
select is(
  (select count(*) from jsonb_array_elements(:'pull'::jsonb -> 'changes') c where c ->> 'op' = 'purge'),
  7::bigint, 'a pull reports the hard-deleted children as op purge');
select is(
  (select c -> 'row' from jsonb_array_elements(:'pull'::jsonb -> 'changes') c
   where c ->> 'entity' = 'items' and c ->> 'id' = :'item1'),
  (select jsonb_build_object('id', id, 'seq', seq, 'deleted_at', deleted_at, 'purged_at', purged_at)
   from public.items where id = :'item1'),
  'a pull delivers the item as a tombstone {id, seq, deleted_at, purged_at}');
select is(
  (select r -> 'row' from jsonb_array_elements(
     public.sync_snapshot('{"protocol_version": 1, "limit": 1000}') -> 'rows') r
   where r ->> 'entity' = 'items' and r ->> 'id' = :'item1'),
  (select jsonb_build_object('id', id, 'seq', seq, 'deleted_at', deleted_at, 'purged_at', purged_at)
   from public.items where id = :'item1'),
  'a snapshot delivers the same tombstone');

select is(tests.push1(:'dev1', tests.change('items', :'item1', null, null, 'purge')) ->> 'seq', :'r'::jsonb ->> 'seq',
  'a repeated purge is applied with no change');

-- ---------------------------------------------------------------------------------------------
-- After purge
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'dev1', tests.change('items', :'item1', null, tests.hlc(90, :'dev1'), 'restore')) as r \gset
select is(:'r'::jsonb ->> 'status', 'purged', 'restore after purge returns purged');
select is((:'r'::jsonb ->> 'purged_at')::timestamptz, (select date_trunc('milliseconds', purged_at) from public.items
  where id = :'item1'), 'the purged ack carries purged_at');
select tests.push1(:'dev1', tests.change('items', :'item1', '{"title": "Chair again"}', tests.hlc(91, :'dev1'))) as r \gset
select is(:'r'::jsonb ->> 'status', 'target_deleted', 'an edit after purge gets target_deleted');
select ok(:'r'::jsonb ? 'deleted_at' and :'r'::jsonb ? 'purged_at', 'target_deleted carries deleted_at and purged_at');
select is(tests.push1(:'dev1', tests.change('item_tags', gen_random_uuid(), jsonb_build_object('item_id', :'item1',
  'tag', 'late', 'source', 'user', 'added_at', now()), tests.hlc(92, :'dev1'))) ->> 'status', 'target_deleted',
  'a new child of a purged item gets target_deleted');
select is(tests.push1(:'dev1', tests.change('items', :'item1', null, tests.hlc(93, :'dev1'), 'delete')) ->> 'status',
  'target_deleted', 'a delete after purge gets target_deleted');
select is(pg_temp.item(:'item1'), '<null> | deleted true | purged true', 'nothing resurrects the purged item');

-- ---------------------------------------------------------------------------------------------
-- sweep_trash: 30 days in Trash, then purge as actor cron
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'item3', '{"type": "image", "captured_by": "mac", "title": "Old"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'item4', '{"type": "image", "captured_by": "mac", "title": "Live"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'item5', '{"type": "image", "captured_by": "mac", "title": "Other old"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'item3', null, tests.hlc(2, :'dev1'), 'delete'),
  tests.change('items', :'item5', null, tests.hlc(2, :'dev1'), 'delete'))) as ignored \gset

select tests.act_as_postgres();
select is(app_private.sweep_trash_user(:'a', now() + interval '29 days'), 0, 'after 29 days nothing is swept');
select is(pg_temp.item(:'item3'), 'Old | deleted true | purged false', 'the item is still in Trash after 29 days');
update public.items set deleted_at = deleted_at - interval '1 day' where id = :'item5';
select is(app_private.sweep_trash_user(:'a', now() + interval '29 days 23 hours'), 1,
  'the sweep purges only the item that has been in Trash for more than 30 days');
select is(pg_temp.item(:'item5'), '<null> | deleted true | purged true', 'that item is purged');
call app_private.sweep_trash(now() + interval '31 days', false);
select is(pg_temp.item(:'item3'), '<null> | deleted true | purged true', 'the sweep procedure purges the other item');
select is(pg_temp.item(:'item4'), 'Live | deleted false | purged false', 'a live item is never swept');
select is(
  (select actor from app_private.change_log l join public.items i on i.seq = l.seq and l.user_id = i.user_id
   where i.id = :'item3'), 'cron', 'the sweep purges as actor cron');
select is(
  (select count(*) from public.items where user_id = :'a' and purged_at is not null), 3::bigint,
  'the purged items stay as tombstones');

select * from finish();
rollback;
