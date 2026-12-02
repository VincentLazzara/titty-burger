-- pgtap:merge_lww (WP-0.5b, docs/dev-plan/02 §6, §7): per-field last-writer-wins by hlc, then counter,
-- then device id; map fields (user_overrides, polish_params, hover_save_sites) merge per key.
begin;
select plan(29);

select tests.create_user('lw_a') as a \gset
-- dev_lo sorts below dev_hi, so a tie on ms and counter goes to dev_hi.
select least(x::text, y::text)::uuid as dev_lo, greatest(x::text, y::text)::uuid as dev_hi
from (select gen_random_uuid() as x, gen_random_uuid() as y) d \gset
select gen_random_uuid() as item1, gen_random_uuid() as item2, gen_random_uuid() as prod,
       gen_random_uuid() as auc \gset

select tests.act_as('lw_a');
select tests.register_device(:'dev_lo', 'mac') as ignored \gset
select tests.register_device(:'dev_hi', 'ios') as ignored \gset
select tests.push(:'dev_lo', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "image", "captured_by": "mac", "title": "Lamp"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'item2', '{"type": "image", "captured_by": "mac", "title": "Chair"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'prod', '{"type": "product", "captured_by": "mac"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'auc', '{"type": "auction", "captured_by": "mac"}', tests.hlc(1, :'dev_lo')),
  tests.change('product_details', :'prod', '{"price": 10}', tests.hlc(1, :'dev_lo')),
  tests.change('auction_details', :'auc', '{"house": "Barn"}', tests.hlc(1, :'dev_lo'))
)) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied'],
  'the starting rows are created');

-- ---------------------------------------------------------------------------------------------
-- Scalars
-- ---------------------------------------------------------------------------------------------

-- Two devices edit different fields of one row; both edits stay.
select tests.push1(:'dev_lo', tests.change('items', :'item1', '{"title": "Brass lamp"}', tests.hlc(2, :'dev_lo')))
  as ignored \gset
select tests.push1(:'dev_hi', tests.change('items', :'item1', '{"favorite": true}', tests.hlc(2, :'dev_hi')))
  as ignored \gset
select is((select (title, favorite)::text from public.items where id = :'item1'), '("Brass lamp",t)',
  'edits to different fields from two devices are both kept');
select is(
  (select array[field_versions ->> 'title', field_versions ->> 'favorite'] from public.items where id = :'item1'),
  array[tests.hlc(2, :'dev_lo'), tests.hlc(2, :'dev_hi')],
  'field_versions keeps the winning version of each field');

-- The same field: a later ms wins even against a higher counter that arrives later.
select tests.push1(:'dev_hi', tests.change('items', :'item1', '{"title": "Later ms"}', tests.hlc(0, :'dev_hi', 1000)))
  as r \gset
select tests.push1(:'dev_lo', tests.change('items', :'item1', '{"title": "Earlier ms"}', tests.hlc(50, :'dev_lo', 999)))
  as r2 \gset
select is((select title from public.items where id = :'item1'), 'Later ms', 'the higher ms wins');
select is(:'r2'::jsonb ->> 'status', 'applied', 'a losing edit is acknowledged as applied');
select is((:'r2'::jsonb ->> 'seq')::bigint, (:'r'::jsonb ->> 'seq')::bigint,
  'a losing edit gets no new seq: the ack carries the row seq');

-- The same ms: the higher counter wins, whatever the device id.
select tests.push1(:'dev_lo', tests.change('items', :'item1', '{"title": "Counter 7"}', tests.hlc(7, :'dev_lo', 2000)))
  as ignored \gset
select tests.push1(:'dev_hi', tests.change('items', :'item1', '{"title": "Counter 6"}', tests.hlc(6, :'dev_hi', 2000)))
  as ignored \gset
select is((select title from public.items where id = :'item1'), 'Counter 7',
  'on equal ms the higher counter wins against a higher device id');

-- The same ms and counter: the higher device id wins, in either arrival order.
select tests.push1(:'dev_lo', tests.change('items', :'item1', '{"title": "From lo"}', tests.hlc(1, :'dev_lo', 3000)))
  as ignored \gset
select tests.push1(:'dev_hi', tests.change('items', :'item1', '{"title": "From hi"}', tests.hlc(1, :'dev_hi', 3000)))
  as ignored \gset
select tests.push1(:'dev_hi', tests.change('items', :'item2', '{"title": "From hi"}', tests.hlc(1, :'dev_hi', 3000)))
  as ignored \gset
select tests.push1(:'dev_lo', tests.change('items', :'item2', '{"title": "From lo"}', tests.hlc(1, :'dev_lo', 3000)))
  as ignored \gset
select is(
  (select array_agg(title order by id = :'item1' desc) from public.items where id in (:'item1', :'item2')),
  array['From hi', 'From hi'], 'on equal ms and counter the higher device id wins in either arrival order');

-- One change with a winning and a losing field applies only the winner.
select tests.push1(:'dev_lo', tests.change_v('items', :'item1', '{"title": "Stale", "archived": true}',
  jsonb_build_object('title', tests.hlc(0, :'dev_lo'), 'archived', tests.hlc(9, :'dev_lo', 4000)))) as ignored \gset
select is((select (title, archived)::text from public.items where id = :'item1'), '("From hi",t)',
  'a change applies the fields that win and skips the fields that lose');

-- ---------------------------------------------------------------------------------------------
-- Map fields: auction_details.user_overrides
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'dev_lo', tests.change_v('auction_details', :'auc',
  '{"user_overrides": {"ends_at": "2026-11-01T18:00:00Z"}}',
  jsonb_build_object('user_overrides.ends_at', tests.hlc(10, :'dev_lo')))) as ignored \gset
select tests.push1(:'dev_hi', tests.change_v('auction_details', :'auc',
  '{"user_overrides": {"current_bid": 120}}',
  jsonb_build_object('user_overrides.current_bid', tests.hlc(10, :'dev_hi')))) as ignored \gset
select is((select user_overrides from public.auction_details where id = :'auc'),
  '{"ends_at": "2026-11-01T18:00:00Z", "current_bid": 120}'::jsonb,
  'two devices set different keys of a map field; both keys stay');
select is(
  (select array(select k from jsonb_object_keys(field_versions) k where k like 'user_overrides%' order by k)
   from public.auction_details where id = :'auc'),
  array['user_overrides.current_bid', 'user_overrides.ends_at'],
  'field_versions holds one version per map key and none for the whole map');

-- The same key resolves by hlc.
select tests.push1(:'dev_hi', tests.change_v('auction_details', :'auc',
  '{"user_overrides": {"ends_at": "2026-11-02T18:00:00Z"}}',
  jsonb_build_object('user_overrides.ends_at', tests.hlc(12, :'dev_hi')))) as ignored \gset
select tests.push1(:'dev_lo', tests.change_v('auction_details', :'auc',
  '{"user_overrides": {"ends_at": "2026-11-03T18:00:00Z", "lot_notes": "Pickup Friday"}}',
  jsonb_build_object('user_overrides.ends_at', tests.hlc(11, :'dev_lo'),
                     'user_overrides.lot_notes', tests.hlc(11, :'dev_lo')))) as ignored \gset
select is((select user_overrides from public.auction_details where id = :'auc'),
  '{"ends_at": "2026-11-02T18:00:00Z", "current_bid": 120, "lot_notes": "Pickup Friday"}'::jsonb,
  'one key of a change loses on hlc while another key of the same change wins');

-- null removes a key; its version stays, so an older write of the key loses.
select tests.push1(:'dev_lo', tests.change_v('auction_details', :'auc', '{"user_overrides": {"current_bid": null}}',
  jsonb_build_object('user_overrides.current_bid', tests.hlc(13, :'dev_lo')))) as ignored \gset
select ok((select not user_overrides ? 'current_bid' from public.auction_details where id = :'auc'),
  'a null value removes the key');
select is((select field_versions ->> 'user_overrides.current_bid' from public.auction_details where id = :'auc'),
  tests.hlc(13, :'dev_lo'), 'the removal keeps its version');
select tests.push1(:'dev_hi', tests.change_v('auction_details', :'auc', '{"user_overrides": {"current_bid": 90}}',
  jsonb_build_object('user_overrides.current_bid', tests.hlc(10, :'dev_hi', -1)))) as r \gset
select ok((select not user_overrides ? 'current_bid' from public.auction_details where id = :'auc'),
  'an older write does not bring a removed key back');
select is(:'r'::jsonb ->> 'status', 'applied', 'a map change in which every key loses is applied');
select is((:'r'::jsonb ->> 'seq')::bigint, (select seq from public.auction_details where id = :'auc'),
  'and it gets no new seq');

-- 02 §6: a fast device that edits one key twice in one push keeps the later edit (clamp per key).
select tests.push1(:'dev_lo', tests.change_v('auction_details', :'auc', '{"user_overrides": {"lot_notes": "Base"}}',
  jsonb_build_object('user_overrides.lot_notes', tests.hlc(50, :'dev_lo')))) as ignored \gset
select tests.push(:'dev_hi', jsonb_build_array(
  tests.change_v('auction_details', :'auc', '{"user_overrides": {"lot_notes": "First"}}',
    jsonb_build_object('user_overrides.lot_notes', tests.hlc(1, :'dev_hi', 3600000))),
  tests.change_v('auction_details', :'auc', '{"user_overrides": {"lot_notes": "Second"}}',
    jsonb_build_object('user_overrides.lot_notes', tests.hlc(2, :'dev_hi', 3600000))))) as r \gset
select is((select user_overrides ->> 'lot_notes' from public.auction_details where id = :'auc'), 'Second',
  'a +1 h device edits a key twice in one push: the later edit stays');
select is((select field_versions ->> 'user_overrides.lot_notes' from public.auction_details where id = :'auc'),
  tests.hlc(52, :'dev_hi'),
  'each clamped key version is the successor of the stored one');

-- ---------------------------------------------------------------------------------------------
-- Map fields: product_details.polish_params, user_settings.hover_save_sites
-- ---------------------------------------------------------------------------------------------

-- A bare versions.<field> covers every key of the map in the change.
select tests.push1(:'dev_lo', tests.change('product_details', :'prod',
  '{"polish_params": {"padding_pct": 8, "shadow": true}}', tests.hlc(20, :'dev_lo'))) as ignored \gset
select is(
  (select array[field_versions ->> 'polish_params.padding_pct', field_versions ->> 'polish_params.shadow']
   from public.product_details where id = :'prod'),
  array[tests.hlc(20, :'dev_lo'), tests.hlc(20, :'dev_lo')],
  'a bare map version applies to each key in the change');
select tests.push1(:'dev_hi', tests.change_v('product_details', :'prod', '{"polish_params": {"padding_pct": 12}}',
  jsonb_build_object('polish_params.padding_pct', tests.hlc(21, :'dev_hi')))) as ignored \gset
select tests.push1(:'dev_lo', tests.change_v('product_details', :'prod', '{"polish_params": {"use_original": true}}',
  jsonb_build_object('polish_params.use_original', tests.hlc(21, :'dev_lo')))) as ignored \gset
select is((select polish_params from public.product_details where id = :'prod'),
  '{"padding_pct": 12, "shadow": true, "use_original": true}'::jsonb, 'polish_params merges per key');

-- Host keys contain dots: the version key splits at the first dot only.
select tests.push1(:'dev_lo', tests.change_v('user_settings', :'a', '{"hover_save_sites": {"example.com": true}}',
  jsonb_build_object('hover_save_sites.example.com', tests.hlc(30, :'dev_lo')))) as ignored \gset
select tests.push1(:'dev_hi', tests.change_v('user_settings', :'a',
  '{"hover_save_sites": {"shop.example.co.uk": false}}',
  jsonb_build_object('hover_save_sites.shop.example.co.uk', tests.hlc(30, :'dev_hi')))) as ignored \gset
select is((select hover_save_sites from public.user_settings where id = :'a'),
  '{"example.com": true, "shop.example.co.uk": false}'::jsonb, 'hover_save_sites merges per host');
select is((select field_versions ->> 'hover_save_sites.shop.example.co.uk' from public.user_settings where id = :'a'),
  tests.hlc(30, :'dev_hi'), 'a host key with dots has its own version');

-- Removing the last key leaves the map null.
select tests.push1(:'dev_lo', tests.change_v('user_settings', :'a',
  '{"hover_save_sites": {"example.com": null, "shop.example.co.uk": null}}',
  jsonb_build_object('hover_save_sites', tests.hlc(31, :'dev_lo')))) as ignored \gset
select is((select hover_save_sites from public.user_settings where id = :'a'), null::jsonb,
  'a map with no keys left is null');

-- Malformed map changes.
select is(
  tests.push1(:'dev_lo', tests.change('product_details', :'prod', '{"polish_params": [1, 2]}', tests.hlc(40, :'dev_lo')))
    - 'client_change_id',
  '{"status": "invalid", "field": "polish_params", "detail": "a map field must be an object"}'::jsonb,
  'a map field that is not an object is invalid');
select is(
  tests.push1(:'dev_lo', tests.change_v('product_details', :'prod', '{"polish_params": {"shadow": false}}',
    jsonb_build_object('price', tests.hlc(40, :'dev_lo')))) ->> 'field',
  'polish_params.shadow', 'a map key without a version is invalid and the ack names the key');

-- ---------------------------------------------------------------------------------------------
-- Server actors merge per key with server versions
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select app_private.apply_change(:'a', 'product_details', :'prod', 'upsert',
  '{"fields": {"polish_params": {"padding_pct": 20}}}', 'system') as r \gset
select is((select polish_params from public.product_details where id = :'prod'),
  '{"padding_pct": 20, "shadow": true, "use_original": true}'::jsonb,
  'a server write changes only the keys it names');
select ok((select field_versions ->> 'polish_params.padding_pct' like '%:server'
           from public.product_details where id = :'prod'), 'a server write stores a server version for the key');
select is(
  app_private.apply_change(:'a', 'product_details', :'prod', 'upsert',
    '{"fields": {"polish_params": {"padding_pct": 20, "gone": null}}}', 'system') ->> 'changed',
  'false', 'a server write of equal values and absent keys changes nothing');

select * from finish();
rollback;
