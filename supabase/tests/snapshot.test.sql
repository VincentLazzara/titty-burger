-- pgtap:snapshot (WP-0.5a, docs/dev-plan/02 §5): with writes between pages, snapshot pages plus deltas
-- from snapshot_seq reproduce the server state exactly.
begin;
select plan(12);
set local timezone = 'UTC';

select tests.create_user('sn_a') as a \gset
select tests.create_user('sn_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_a2, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as i1, gen_random_uuid() as i2, gen_random_uuid() as i3, gen_random_uuid() as i4,
       gen_random_uuid() as i5, gen_random_uuid() as i6, gen_random_uuid() as c1, gen_random_uuid() as c2,
       gen_random_uuid() as c3, gen_random_uuid() as r1, gen_random_uuid() as s1, gen_random_uuid() as ic1,
       gen_random_uuid() as t1, gen_random_uuid() as t2, gen_random_uuid() as l1, gen_random_uuid() as rem1,
       gen_random_uuid() as rem2, gen_random_uuid() as n1 \gset
select encode(sha256('sn-a'::bytea), 'hex') as sha \gset

-- ---------------------------------------------------------------------------------------------
-- Server state for two users
-- ---------------------------------------------------------------------------------------------

select tests.act_as('sn_b');
select tests.register_device(:'dev_b', 'mac') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', gen_random_uuid(), '{"type": "note", "captured_by": "mac"}', tests.hlc(1, :'dev_b')),
  tests.change('collections', gen_random_uuid(), '{"name": "B", "sort_key": "a0"}', tests.hlc(1, :'dev_b')))) as ignored \gset

select tests.act_as('sn_a');
select tests.register_device(:'dev_a', 'mac') as ignored \gset
select tests.register_device(:'dev_a2', 'ios') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'i1', '{"type": "product", "captured_by": "mac", "title": "One"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'i2', '{"type": "note", "captured_by": "mac", "title": "Two"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'i3', '{"type": "link", "captured_by": "mac", "title": "Three"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'i4', '{"type": "image", "captured_by": "mac", "title": "Four"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'i5', '{"type": "image", "captured_by": "mac", "title": "Five"}', tests.hlc(1, :'dev_a')),
  tests.change('collections', :'c1', '{"name": "One", "sort_key": "a0"}', tests.hlc(1, :'dev_a')),
  tests.change('collections', :'c2', '{"name": "Two", "sort_key": "a1"}', tests.hlc(1, :'dev_a')),
  tests.change('tag_rules', :'r1', '{"match_kind": "type", "match_value": "product", "tag": "shop"}', tests.hlc(1, :'dev_a')),
  tests.change('assets', :'s1', jsonb_build_object('item_id', :'i1', 'role', 'original', 'acquisition', 'page_local',
    'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha', 'bucket', 'originals', 'storage_path', :'a' || '/' || :'sha',
    'state', 'pending_upload', 'origin_device_id', :'dev_a'), tests.hlc(1, :'dev_a')),
  tests.change('item_collections', :'ic1', jsonb_build_object('item_id', :'i1', 'collection_id', :'c1', 'added_at', now()),
    tests.hlc(1, :'dev_a')),
  tests.change('item_tags', :'t1', jsonb_build_object('item_id', :'i2', 'tag', 'Idea', 'tag_norm', 'idea', 'source', 'user',
    'added_at', now()), tests.hlc(1, :'dev_a')),
  tests.change('item_links', :'l1', jsonb_build_object('item_id', :'i1', 'related_item_id', :'i2', 'relation', 'comparable'),
    tests.hlc(1, :'dev_a')),
  tests.change('product_details', :'i1', '{"price": 20, "currency": "USD"}', tests.hlc(1, :'dev_a')),
  tests.change('reminders', :'rem1', jsonb_build_object('item_id', :'i3', 'kind', 'absolute',
    'fire_at_requested', now() + interval '1 day'), tests.hlc(1, :'dev_a')),
  tests.change('user_settings', :'a', '{"home_label": "Home"}', tests.hlc(1, :'dev_a')),
  tests.change('note_revisions', :'n1', jsonb_build_object('item_id', :'i2', 'device_id', :'dev_a', 'body_md', 'Hello'),
    tests.hlc(1, :'dev_a'))
)) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied'],
  'the starting rows are created');

-- ---------------------------------------------------------------------------------------------
-- Client: an empty store plus one stale row; writes from another device between pages
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select next_seq - 1 as expected_snap from app_private.sync_counters where user_id = :'a' \gset

create temp table client (entity text, id uuid, row jsonb, seen boolean not null default false,
  primary key (entity, id)) on commit drop;
create temp table writes (page int, changes jsonb) on commit drop;
grant all on client, writes to authenticated;
select gen_random_uuid() as stale \gset
insert into client values ('items', :'stale', '{"title": "stale"}', false);

insert into writes values
(1, jsonb_build_array(
  tests.change('items', :'i1', '{"title": "One, edited"}', tests.hlc(10, :'dev_a2')),
  tests.change('items', :'i6', '{"type": "note", "captured_by": "ios", "title": "Six"}', tests.hlc(10, :'dev_a2')),
  tests.change('items', :'i3', null, tests.hlc(10, :'dev_a2'), 'delete'))),
(2, jsonb_build_array(
  tests.change('collections', :'c3', '{"name": "Three", "sort_key": "a2"}', tests.hlc(11, :'dev_a2')),
  tests.change('tag_rules', :'r1', '{"tag": "shopping"}', tests.hlc(11, :'dev_a2')),
  tests.change('item_tags', :'t2', jsonb_build_object('item_id', :'i1', 'tag', 'Lamp', 'tag_norm', 'lamp',
    'source', 'user', 'added_at', now()), tests.hlc(11, :'dev_a2')))),
(3, jsonb_build_array(
  tests.change('user_settings', :'a', '{"home_label": "Studio"}', tests.hlc(12, :'dev_a2')),
  tests.change('product_details', :'i1', '{"price": 18}', tests.hlc(12, :'dev_a2')),
  tests.change('item_collections', :'ic1', null, tests.hlc(12, :'dev_a2'), 'delete'))),
(4, jsonb_build_array(
  tests.change('items', :'i2', '{"title": "Two, edited"}', tests.hlc(13, :'dev_a2')),
  tests.change('reminders', :'rem2', jsonb_build_object('item_id', :'i6', 'kind', 'absolute',
    'fire_at_requested', now() + interval '2 days'), tests.hlc(13, :'dev_a2'))));

-- 02 §5 steps 2-5: pages (applying writes after page n), drop unseen rows of completed entities,
-- then pull deltas from snapshot_seq.
create function pg_temp.full_resync(p_writer uuid, p_limit int) returns jsonb
language plpgsql
as $$
declare
  v_page jsonb;
  v_cursor jsonb;
  v_snap bigint;
  v_pages int := 0;
  v_since bigint;
begin
  loop
    v_page := public.sync_snapshot(jsonb_build_object('protocol_version', 1, 'limit', p_limit,
      'snapshot_seq', v_snap, 'cursor', v_cursor));
    v_snap := (v_page ->> 'snapshot_seq')::bigint;
    v_pages := v_pages + 1;
    insert into pg_temp.client (entity, id, row, seen)
      select r ->> 'entity', (r ->> 'id')::uuid, r -> 'row', true from jsonb_array_elements(v_page -> 'rows') r
      on conflict (entity, id) do update set row = excluded.row, seen = true;
    delete from pg_temp.client c where not c.seen
      and c.entity in (select jsonb_array_elements_text(v_page -> 'completed_entities'));
    perform tests.push(p_writer, w.changes) from pg_temp.writes w where w.page = v_pages;
    exit when not (v_page ->> 'has_more')::boolean;
    v_cursor := v_page -> 'cursor';
  end loop;
  v_since := v_snap;
  loop
    v_page := public.sync_pull(jsonb_build_object('protocol_version', 1, 'since', v_since, 'limit', 2));
    delete from pg_temp.client c using jsonb_array_elements(v_page -> 'changes') x
      where x ->> 'op' = 'purge' and c.entity = x ->> 'entity' and c.id = (x ->> 'id')::uuid;
    insert into pg_temp.client (entity, id, row, seen)
      select x ->> 'entity', (x ->> 'id')::uuid, x -> 'row', true from jsonb_array_elements(v_page -> 'changes') x
      where x ->> 'op' = 'upsert'
      on conflict (entity, id) do update set row = excluded.row;
    v_since := (v_page ->> 'cursor')::bigint;
    exit when not (v_page ->> 'has_more')::boolean;
  end loop;
  return jsonb_build_object('snapshot_seq', v_snap, 'pages', v_pages);
end;
$$;
grant execute on function pg_temp.full_resync(uuid, int) to authenticated;

create function pg_temp.server_state(p_uid uuid) returns table (entity text, id uuid, data jsonb)
language plpgsql
as $$
declare
  v_entity text;
begin
  foreach v_entity in array app_private.pull_entities() loop
    return query execute format(
      'select %L::text, t.id, app_private.row_json(%L, to_jsonb(t)) from public.%I t where t.user_id = $1',
      v_entity, v_entity, v_entity) using p_uid;
  end loop;
end;
$$;

select tests.act_as('sn_a');
select pg_temp.full_resync(:'dev_a2', 3) as run \gset

-- ---------------------------------------------------------------------------------------------
-- Checks
-- ---------------------------------------------------------------------------------------------

select is((:'run'::jsonb ->> 'snapshot_seq')::bigint, :'expected_snap'::bigint,
  'the first page fixes snapshot_seq at next_seq - 1');
select cmp_ok((:'run'::jsonb ->> 'pages')::int, '>', 4, 'writes landed between several pages');

select tests.act_as_postgres();
select set_eq(
  'select entity, id, row from client',
  format('select entity, id, data from pg_temp.server_state(%L)', :'a'),
  'snapshot plus deltas reproduce the server state exactly');
select is((select count(*) from client where id = :'stale'), 0::bigint,
  'a local row in no page of a completed entity is removed');
select is((select count(*) from client where (row ->> 'user_id')::uuid = :'b'), 0::bigint,
  'no row of another user arrives');
select ok((select row ->> 'deleted_at' is not null from client where id = :'i3'),
  'an item deleted during the snapshot arrives as a tombstone');
select ok(not exists (select 1 from client where row ? 'search'), 'snapshot rows do not carry the search column');

-- One large page: every entity in the fixed order.
select tests.act_as('sn_a');
select public.sync_snapshot('{"protocol_version": 1, "limit": 1000}') as big \gset
select is(
  array(select e from jsonb_array_elements_text(:'big'::jsonb -> 'completed_entities') e),
  array['devices', 'items', 'collections', 'tag_rules', 'assets', 'item_collections', 'item_tags', 'note_revisions',
        'item_links', 'product_details', 'auction_details', 'price_observations', 'reminders', 'reminder_deliveries',
        'reading_content', 'transcripts', 'user_settings', 'auctions', 'auction_lots', 'item_attributes',
        'assistant_calls', 'research_reports', 'plan_entries', 'assistant_profile', 'past_purchases', 'page_blocks',
        'collection_places', 'stacks', 'collection_media'],
  'pages walk the entities in a fixed order and complete each one');
select ok(
  (:'big'::jsonb ->> 'has_more')::boolean = false and :'big'::jsonb -> 'cursor' = 'null'::jsonb,
  'the last page has no cursor');
select throws_ok(
  $$select public.sync_snapshot('{"protocol_version": 1, "cursor": {"entity": "nope", "id": null}}')$$,
  '22023', null, 'an unknown cursor entity is a bad request');

-- A purged item (written by 0.5d) is only its tombstone.
select tests.act_as_postgres();
update public.items set purged_at = now(), deleted_at = now(), title = null where id = :'i5';
select tests.act_as('sn_a');
select is(
  (select r -> 'row' from jsonb_array_elements(
     public.sync_snapshot('{"protocol_version": 1, "limit": 1000}') -> 'rows') r
   where r ->> 'id' = :'i5'),
  (select jsonb_build_object('id', id, 'seq', seq, 'deleted_at', deleted_at, 'purged_at', purged_at)
   from public.items where id = :'i5'),
  'a purged item appears as {id, seq, deleted_at, purged_at}');

select * from finish();
rollback;
