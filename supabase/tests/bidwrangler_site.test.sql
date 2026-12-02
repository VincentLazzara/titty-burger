-- pgtap:bidwrangler_site (user 2026-11-07): a BidWrangler lot saves with product_details.site
-- `bidwrangler` and auction_details.house_color; a later write changes the color; a color that is
-- not `#rrggbb` is refused; an unknown site is still refused.
begin;
select plan(6);

select tests.create_user('bw_a') as a \gset
select gen_random_uuid() as dev, gen_random_uuid() as lot \gset

select tests.act_as('bw_a');
select tests.register_device(:'dev', 'firefox') as ignored \gset
select tests.push(:'dev', jsonb_build_array(
  tests.change('items', :'lot', '{"type": "auction", "captured_by": "extension", "source_url": "https://bid.enlistedauctions.com/ui/auctions/172903/26890142"}', tests.hlc(1, :'dev')),
  tests.change('product_details', :'lot', '{"site": "bidwrangler", "listing_id": "26890142"}', tests.hlc(1, :'dev')),
  tests.change('auction_details', :'lot', jsonb_build_object('house', 'Enlisted Auctions',
    'house_color', '#be1e2e', 'refresh_capability', 'unattended', 'observed_status', 'open'),
    tests.hlc(1, :'dev')))) as setup \gset

select is(
  (select array_agg(a ->> 'status') from jsonb_array_elements(:'setup'::jsonb -> 'acks') a),
  array['applied', 'applied', 'applied'], 'a BidWrangler lot saves');
select is((select house_color from public.auction_details where id = :'lot'), '#be1e2e',
  'the house color is stored');

select is(tests.push1(:'dev', tests.change('auction_details', :'lot', '{"house_color": "#0b584f"}',
  tests.hlc(2, :'dev'))) ->> 'status', 'applied', 'a client writes the color later');
select is((select house_color from public.auction_details where id = :'lot'), '#0b584f',
  'the later color wins');

select is(tests.push1(:'dev', tests.change('auction_details', :'lot', '{"house_color": "red"}',
  tests.hlc(3, :'dev'))) ->> 'status', 'invalid', 'a color that is not #rrggbb is refused');

select is(tests.push1(:'dev', tests.change('product_details', :'lot', '{"site": "ebay"}',
  tests.hlc(4, :'dev'))) ->> 'status', 'invalid', 'an unknown site is still refused');

select * from finish();
rollback;
