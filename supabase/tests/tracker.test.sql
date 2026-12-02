-- pgtap:tracker (WP-6.1, docs/dev-plan/02 "Tracker tables", spec Rev 06 SHOP-10 / LIB-10): tracked auctions
-- and lots are client-writable with LWW on observed fields and per-key merge of attributes, user_overrides and
-- user_flags; state, archived_at and final_bid are server-maintained; archive_auctions closes and archives
-- ended auctions and records final bids; prune_archived_lots trims old lots; assistant_log peeks and writes
-- the call log; purging a saved lot's item clears the link and the item's attributes.
begin;
select plan(38);

select tests.create_user('tk_a') as a \gset
select tests.create_user('tk_b') as b \gset
select gen_random_uuid() as mac, gen_random_uuid() as mac2, gen_random_uuid() as dev_b,
       gen_random_uuid() as auc, gen_random_uuid() as old_auc, gen_random_uuid() as auc_b,
       gen_random_uuid() as lot1, gen_random_uuid() as lot2, gen_random_uuid() as lot3, gen_random_uuid() as old_lot,
       gen_random_uuid() as item, gen_random_uuid() as item_b \gset

create function pg_temp.lot(p_dev uuid, p_id uuid, p_auction uuid, p_number text, p_fields jsonb default '{}')
returns jsonb
language sql
as $$
  select tests.change('auction_lots', p_id, jsonb_build_object('auction_id', p_auction, 'lot_number', p_number,
    'site_lot_id', 'L' || p_number, 'title', 'Lot ' || p_number, 'currency', 'USD',
    'observed_status', 'open', 'observed_at', now()) || p_fields, tests.hlc(1, p_dev))
$$;
grant execute on function pg_temp.lot(uuid, uuid, uuid, text, jsonb) to authenticated;

select tests.act_as('tk_a');
select tests.register_device(:'mac', 'mac', '{"protocol_version": 2}') as ignored \gset
select tests.register_device(:'mac2', 'mac', '{"protocol_version": 2}') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Create (5)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'mac', jsonb_build_array(
  tests.change('auctions', :'auc', jsonb_build_object('site', 'hibid', 'url', 'https://laughlin.hibid.com/catalog/701234',
    'site_auction_id', '701234', 'house', 'Laughlin Auctions', 'title', 'Fall estate sale',
    'observed_ends_at', now() + interval '2 days', 'pickup_text', 'Thursday, October 15th from 1-6PM',
    'lot_count', 3, 'last_pulled_at', now(), 'last_pulled_by', :'mac'), tests.hlc(1, :'mac')),
  pg_temp.lot(:'mac', :'lot1', :'auc', '1', jsonb_build_object('observed_current_bid', 40, 'observed_bid_count', 3,
    'image_urls', '["https://cdn.hibid.com/a.jpg", "https://cdn.hibid.com/b.jpg"]'::jsonb,
    'description', 'Walnut side table')),
  pg_temp.lot(:'mac', :'lot2', :'auc', '2', '{"observed_current_bid": 0, "observed_bid_count": 0}'),
  pg_temp.lot(:'mac', :'lot3', :'auc', '3', '{"observed_current_bid": 15, "observed_bid_count": 1}'),
  tests.change('items', :'item', '{"type": "auction", "captured_by": "mac", "title": "Walnut side table"}',
    tests.hlc(1, :'mac')))) as setup \gset

select is(
  (select count(*) from jsonb_array_elements(:'setup'::jsonb -> 'acks') a where a ->> 'status' <> 'applied'),
  0::bigint, 'an auction, its lots and an item are applied');
select is((select state from public.auctions where id = :'auc'), 'open', 'a new auction is open');
select is((select count(*) from public.auction_lots where auction_id = :'auc'), 3::bigint, 'three lots exist');
select is((select pickup_text from public.auctions where id = :'auc'), 'Thursday, October 15th from 1-6PM',
  'pickup_text is stored as printed');
select is(tests.push1(:'mac', tests.change('auction_details', :'item', '{"pickup_text": "Friday 9-5"}',
  tests.hlc(2, :'mac'))) ->> 'status', 'applied', 'auction_details.pickup_text is client-writable');

-- ---------------------------------------------------------------------------------------------
-- Last-writer-wins and maps (7)
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'mac2', tests.change('auction_lots', :'lot1', '{"observed_current_bid": 55}',
  tests.hlc(5, :'mac2'))) as ignored \gset
select tests.push1(:'mac', tests.change('auction_lots', :'lot1', '{"observed_current_bid": 45}',
  tests.hlc(3, :'mac'))) as stale \gset
select is(:'stale'::jsonb ->> 'status', 'applied', 'an older observed value is acknowledged');
select is((select observed_current_bid from public.auction_lots where id = :'lot1'), 55.00::numeric(14, 2),
  'the newer observed bid wins');

select tests.push1(:'mac', tests.change_v('auction_lots', :'lot1',
  jsonb_build_object('user_flags', jsonb_build_object('seen_at', now(), 'starred', true)),
  jsonb_build_object('user_flags.seen_at', tests.hlc(6, :'mac'), 'user_flags.starred', tests.hlc(6, :'mac'))))
  as ignored \gset
select tests.push1(:'mac2', tests.change_v('auction_lots', :'lot1', '{"user_flags": {"junk": true}}',
  jsonb_build_object('user_flags.junk', tests.hlc(6, :'mac2')))) as ignored \gset
select is((select user_flags ?& array['seen_at', 'starred', 'junk'] from public.auction_lots where id = :'lot1'), true,
  'user_flags keys from two devices merge');

select tests.push1(:'mac', tests.change_v('auction_lots', :'lot1',
  '{"attributes": {"category": "table", "room": "living", "junk": false}}',
  jsonb_build_object('attributes', tests.hlc(7, :'mac')))) as ignored \gset
select tests.push1(:'mac2', tests.change_v('auction_lots', :'lot1', '{"user_overrides": {"category": "side table"}}',
  jsonb_build_object('user_overrides.category', tests.hlc(8, :'mac2')))) as ignored \gset
select tests.push1(:'mac', tests.change_v('auction_lots', :'lot1', '{"attributes": {"category": "nightstand"}}',
  jsonb_build_object('attributes.category', tests.hlc(9, :'mac')))) as ignored \gset
select is((select attributes ->> 'category' from public.auction_lots where id = :'lot1'), 'nightstand',
  'a new suggestion replaces the suggested category');
select is((select attributes ->> 'room' from public.auction_lots where id = :'lot1'), 'living',
  'other suggested keys stay');
select is((select user_overrides ->> 'category' from public.auction_lots where id = :'lot1'), 'side table',
  'a new suggestion does not change the user''s override');

select tests.push1(:'mac', tests.change_v('item_attributes', :'item',
  '{"attributes": {"category": "table", "finish": ["walnut"]}, "user_overrides": {"room": "bedroom"}}',
  jsonb_build_object('attributes', tests.hlc(3, :'mac'), 'user_overrides', tests.hlc(3, :'mac')))) as ia \gset
select is(:'ia'::jsonb ->> 'status', 'applied', 'item_attributes is written for an own item');

-- ---------------------------------------------------------------------------------------------
-- Allow-list and references (9)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'mac', tests.change('auctions', :'auc', '{"state": "archived"}', tests.hlc(10, :'mac')))
  ->> 'status', 'forbidden_field', 'clients cannot write auctions.state');
select is(tests.push1(:'mac', tests.change('auctions', :'auc', jsonb_build_object('archived_at', now()),
  tests.hlc(10, :'mac'))) ->> 'status', 'forbidden_field', 'clients cannot write auctions.archived_at');
select is(tests.push1(:'mac', tests.change('auction_lots', :'lot1', '{"final_bid": 1}', tests.hlc(10, :'mac')))
  ->> 'status', 'forbidden_field', 'clients cannot write auction_lots.final_bid');
select is(tests.push1(:'mac', tests.change('auction_lots', :'lot1', '{"lot_number": "99"}', tests.hlc(10, :'mac')))
  ->> 'status', 'forbidden_field', 'lot_number is create-only');
select is(tests.push1(:'mac', tests.change('auctions', :'auc', null, tests.hlc(10, :'mac'), 'delete'))
  ->> 'status', 'invalid', 'auctions are hidden, not deleted');
select is(tests.push1(:'mac', tests.change('assistant_calls', gen_random_uuid(), '{"mode": "tag", "model": "x",
  "input_tokens": 1, "output_tokens": 1, "cost_usd": 0}', tests.hlc(10, :'mac'))) ->> 'status', 'invalid',
  'clients cannot write assistant_calls');

select tests.act_as('tk_b');
select tests.register_device(:'dev_b', 'mac', '{"protocol_version": 2}') as ignored \gset
select tests.push1(:'dev_b', tests.change('items', :'item_b', '{"type": "auction", "captured_by": "mac"}',
  tests.hlc(1, :'dev_b'))) as ignored \gset
select is(tests.push1(:'dev_b', pg_temp.lot(:'dev_b', gen_random_uuid(), :'auc', '7')) ->> 'status',
  'forbidden_reference', 'a lot cannot point at another user''s auction');
select is(tests.push1(:'dev_b', tests.change('item_attributes', :'item', '{"attributes": {"room": "x"}}',
  tests.hlc(2, :'dev_b'))) ->> 'status', 'forbidden_reference', 'item_attributes of another user''s item is refused');
select tests.act_as('tk_a');
select is(tests.push1(:'mac', tests.change('auction_lots', :'lot1', jsonb_build_object('item_id', :'item_b'),
  tests.hlc(11, :'mac'))) ->> 'status', 'forbidden_reference', 'a lot cannot point at another user''s item');

-- ---------------------------------------------------------------------------------------------
-- Pull (2)
-- ---------------------------------------------------------------------------------------------

select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pulled \gset
select ok(exists (select 1 from jsonb_array_elements(:'pulled'::jsonb -> 'changes') c
                  where c ->> 'entity' = 'auction_lots' and c -> 'row' ->> 'id' = :'lot1'),
  'a pull carries auction_lots rows');
select ok(not exists (select 1 from jsonb_array_elements(:'pulled'::jsonb -> 'changes') c
                      where c ->> 'entity' = 'auctions' and c -> 'row' ->> 'user_id' <> :'a'),
  'a pull carries only the caller''s auctions');

-- ---------------------------------------------------------------------------------------------
-- assistant_log (6)
-- ---------------------------------------------------------------------------------------------

select is((public.assistant_log('{"protocol_version": 2, "peek": true}') ->> 'month_usd')::numeric, 0::numeric,
  'peek with no calls is 0');
select public.assistant_log(jsonb_build_object('protocol_version', 2, 'mode', 'tag', 'model', 'claude-haiku-5-5',
  'input_tokens', 1200, 'output_tokens', 150, 'cost_usd', 0.0021, 'target_kind', 'lot', 'target_id', :'lot1'))
  as logged \gset
select is(:'logged'::jsonb ->> 'status', 'ok', 'assistant_log writes a call');
select is((:'logged'::jsonb ->> 'month_usd')::numeric, 0.0021::numeric, 'month_usd includes the new call');
select is((:'logged'::jsonb ->> 'cap_usd')::numeric, 20::numeric, 'the default cap is 20 USD');
select is(public.assistant_log('{"protocol_version": 2, "mode": "dance", "model": "x"}') ->> 'status', 'invalid',
  'an unknown mode is invalid');
select tests.act_as('tk_b');
select is((public.assistant_log('{"protocol_version": 2, "peek": true}') ->> 'month_usd')::numeric, 0::numeric,
  'another user''s calls are not counted');

-- ---------------------------------------------------------------------------------------------
-- Archive and prune (6)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('tk_a');
select tests.push(:'mac', jsonb_build_array(
  tests.change('auctions', :'old_auc', jsonb_build_object('site', 'hibid', 'url', 'https://bigred.hibid.com/catalog/512398',
    'site_auction_id', '512398', 'observed_ends_at', now() + interval '1 hour'), tests.hlc(12, :'mac')),
  pg_temp.lot(:'mac', :'old_lot', :'old_auc', '1', '{"observed_current_bid": 80, "observed_bid_count": 4}'))) as ignored \gset
select tests.act_as_postgres();
update public.auctions set observed_ends_at = now() - interval '2 hours' where id = :'auc';
update public.auctions set observed_ends_at = now() - interval '25 hours' where id = :'old_auc';
select app_private.archive_auctions_user(:'a', now()) as archived \gset
select is((select state from public.auctions where id = :'auc'), 'closed', 'an auction that ended 2 h ago is closed');
select is((select state from public.auctions where id = :'old_auc'), 'archived',
  'an auction that ended 25 h ago is archived');
select is((select final_bid from public.auction_lots where id = :'old_lot'), 80.00::numeric(14, 2),
  'archiving records the last observed bid as final_bid');
select is((select actor from app_private.change_log where user_id = :'a' and entity = 'auctions'
  and entity_id = :'old_auc' order by seq desc limit 1), 'cron', 'the archive is written as actor cron');

update public.auctions set observed_ends_at = now() - interval '25 hours' where id = :'auc';
select app_private.archive_auctions_user(:'a', now()) as archived2 \gset
select ok((select final_bid = 55 from public.auction_lots where id = :'lot1')
  and (select final_bid is null from public.auction_lots where id = :'lot2'),
  'a lot with bids gets final_bid; a lot without bids does not');
select app_private.prune_archived_lots_user(:'a', now() + interval '31 days') as pruned \gset
select ok((select description is null and image_urls = '["https://cdn.hibid.com/a.jpg"]'::jsonb
           from public.auction_lots where id = :'lot1'),
  'prune_archived_lots keeps the first image and drops the description after 30 days');

-- ---------------------------------------------------------------------------------------------
-- Purge of a saved lot's item (3)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('tk_a');
select tests.push1(:'mac', tests.change('auction_lots', :'lot3', jsonb_build_object('item_id', :'item'),
  tests.hlc(13, :'mac'))) as ignored \gset
select is((select item_id from public.auction_lots where id = :'lot3'), :'item'::uuid, 'a saved lot links its item');
select tests.push1(:'mac', tests.change('items', :'item', null, tests.hlc(14, :'mac'), 'purge')) as purged_item \gset
select ok((select item_id is null from public.auction_lots where id = :'lot3'),
  'purging the item clears the lot''s item_id');
select ok(not exists (select 1 from public.item_attributes where id = :'item'), 'purging the item purges its attributes');

select * from finish();
rollback;
