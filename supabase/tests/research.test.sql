-- pgtap:research (WP-7.1, docs/dev-plan/02 "Research and plan tables", spec Rev 06 SHOP-11 / 12 / 14):
-- reports, plan entries, the profile and past purchases are synced; assistant_apply writes as actor
-- 'assistant' within its own allow-list, with receipts; an assistant write wins over an older user edit and
-- says so (set_by); assistant_context returns only the caller's rows; the monthly cap is the profile's;
-- purging an item removes its reports and plan entry.
begin;
select plan(30);

select tests.create_user('rs_a') as a \gset
select tests.create_user('rs_b') as b \gset
select gen_random_uuid() as dev, gen_random_uuid() as dev_b, gen_random_uuid() as auc, gen_random_uuid() as old_auc,
       gen_random_uuid() as lot, gen_random_uuid() as old_lot, gen_random_uuid() as lot_b, gen_random_uuid() as auc_b,
       gen_random_uuid() as item, gen_random_uuid() as lamp, gen_random_uuid() as report, gen_random_uuid() as entry,
       gen_random_uuid() as buy, gen_random_uuid() as ccid \gset

select tests.act_as('rs_a');
select tests.register_device(:'dev', 'mac', '{"protocol_version": 2}') as ignored \gset
select tests.push(:'dev', jsonb_build_array(
  tests.change('auctions', :'auc', '{"site": "hibid", "url": "https://hibid.com/catalog/1"}', tests.hlc(1, :'dev')),
  tests.change('auctions', :'old_auc', '{"site": "hibid", "url": "https://hibid.com/catalog/2"}', tests.hlc(1, :'dev')),
  tests.change('auction_lots', :'lot', jsonb_build_object('auction_id', :'auc', 'lot_number', '1', 'title', 'Brass lamp',
    'attributes', '{"category": "lamp"}'::jsonb), tests.hlc(1, :'dev')),
  tests.change('auction_lots', :'old_lot', jsonb_build_object('auction_id', :'old_auc', 'lot_number', '1',
    'title', 'Old brass lamp', 'observed_current_bid', 30, 'observed_bid_count', 2,
    'attributes', '{"category": "lamp"}'::jsonb), tests.hlc(1, :'dev')),
  tests.change('items', :'item', '{"type": "auction", "captured_by": "mac", "title": "Walnut table"}', tests.hlc(1, :'dev')),
  tests.change('items', :'lamp', '{"type": "product", "captured_by": "mac", "title": "Floor lamp"}', tests.hlc(1, :'dev')),
  tests.change('item_attributes', :'lamp', '{"attributes": {"category": "lamp"}}', tests.hlc(1, :'dev')),
  tests.change('past_purchases', :'buy', jsonb_build_object('title', 'Rattan lamp', 'category', 'lamp',
    'price_paid', 45, 'verdict', 'regret', 'item_id', :'item'), tests.hlc(1, :'dev')))) as setup \gset

select is(
  (select count(*) from jsonb_array_elements(:'setup'::jsonb -> 'acks') a where a ->> 'status' <> 'applied'),
  0::bigint, 'setup push applied');

-- ---------------------------------------------------------------------------------------------
-- Client writes (6)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev', tests.change('research_reports', :'report', jsonb_build_object('target_kind', 'lot',
  'lot_id', :'lot', 'kind', 'used', 'effort', 'quick'), tests.hlc(2, :'dev'))) ->> 'status', 'applied',
  'a client creates a running report');
select is((select status from public.research_reports where id = :'report'), 'running', 'a new report is running');
select is(tests.push1(:'dev', tests.change('research_reports', gen_random_uuid(), jsonb_build_object('target_kind', 'lot',
  'lot_id', :'lot', 'item_id', :'item', 'kind', 'used', 'effort', 'quick'), tests.hlc(2, :'dev'))) ->> 'status', 'invalid',
  'a report has exactly one target');
select is(tests.push1(:'dev', tests.change('items', :'item', '{"budget": 150, "budget_currency": "USD"}',
  tests.hlc(3, :'dev'))) ->> 'status', 'applied', 'items.budget is client-writable');
select is(tests.push1(:'dev', tests.change('assistant_profile', gen_random_uuid(), '{"profile_md": "x"}',
  tests.hlc(3, :'dev'))) ->> 'status', 'invalid', 'the profile id is the user id');
select is(tests.push1(:'dev', tests.change('assistant_profile', :'a', '{"profile_md": "We like mid-century walnut.",
  "monthly_budget_usd": 35}', tests.hlc(3, :'dev'))) ->> 'status', 'applied', 'the user writes the profile');

-- ---------------------------------------------------------------------------------------------
-- assistant_apply (12)
-- ---------------------------------------------------------------------------------------------

-- The user puts the lot in tier B; the assistant moves it to S afterwards.
select tests.push1(:'dev', tests.change('plan_entries', :'entry', jsonb_build_object('target_kind', 'lot', 'lot_id', :'lot',
  'tier', 'B', 'sort_key', 'a0', 'max_bid', 60), tests.hlc(4, :'dev'))) as ignored \gset
select public.assistant_apply(jsonb_build_object('protocol_version', 2, 'changes', jsonb_build_array(
  jsonb_build_object('client_change_id', :'ccid', 'entity', 'plan_entries', 'id', :'entry', 'op', 'upsert',
    'fields', jsonb_build_object('tier', 'S', 'note', 'Rare finish, worth the drive', 'set_by', 'user'))))) as applied \gset
select is(:'applied'::jsonb -> 'acks' -> 0 ->> 'status', 'applied', 'assistant_apply writes a plan entry');
select ok((select tier = 'S' and set_by = 'assistant' and max_bid = 60 from public.plan_entries where id = :'entry'),
  'the assistant''s tier wins over the older user edit, set_by says so, other fields stay');
select tests.act_as_postgres();
select is((select actor from app_private.change_log where user_id = :'a' and entity = 'plan_entries'
  and entity_id = :'entry' order by seq desc limit 1), 'assistant', 'the change is logged as actor assistant');
select is((select field_versions ->> 'tier' from public.plan_entries where id = :'entry') like '%:server', true,
  'assistant writes carry server versions');
select tests.act_as('rs_a');
select is(public.assistant_apply(jsonb_build_object('protocol_version', 2, 'changes', jsonb_build_array(
  jsonb_build_object('client_change_id', :'ccid', 'entity', 'plan_entries', 'id', :'entry', 'op', 'upsert',
    'fields', '{"tier": "C"}'::jsonb)))) -> 'acks' -> 0 ->> 'status', 'already_applied', 'a replay is already_applied');
select is((select tier from public.plan_entries where id = :'entry'), 'S', 'a replay changes nothing');

-- The user sets it back later.
select is(tests.push1(:'dev', tests.change('plan_entries', :'entry', '{"tier": "B", "set_by": "user"}',
  tests.hlc(1, :'dev', 60000))) ->> 'status', 'applied', 'the user sets the tier back');
select is((select tier from public.plan_entries where id = :'entry'), 'B', 'a later user edit wins');

create function pg_temp.assist(p_entity text, p_id uuid, p_fields jsonb) returns jsonb
language sql
as $$
  select public.assistant_apply(jsonb_build_object('protocol_version', 2, 'changes', jsonb_build_array(
    jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', p_entity, 'id', p_id, 'op', 'upsert',
      'fields', p_fields)))) -> 'acks' -> 0
$$;
grant execute on function pg_temp.assist(text, uuid, jsonb) to authenticated;

select is(pg_temp.assist('auctions', :'auc', '{"state": "archived"}') ->> 'status', 'invalid',
  'the assistant cannot write auctions');
select ok(pg_temp.assist('items', :'item', '{"type": "note"}') @> '{"status": "forbidden_field", "field": "type"}',
  'the assistant cannot write items.type');
select ok(pg_temp.assist('item_attributes', :'lamp', '{"user_overrides": {"category": "x"}}')
  @> '{"status": "forbidden_field", "field": "user_overrides"}', 'the assistant cannot write the user''s overrides');
select is(pg_temp.assist('assistant_profile', :'a', '{"memory_md": "Has 4 lamps."}') ->> 'status', 'applied',
  'the assistant writes its memory');

-- ---------------------------------------------------------------------------------------------
-- assistant_context (8)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
update public.auctions set state = 'archived' where id = :'old_auc';
update public.auction_lots set final_bid = 30 where id = :'old_lot';
select tests.act_as('rs_a');
select public.assistant_context(jsonb_build_object('protocol_version', 2, 'scope', 'lot', 'lot_id', :'lot')) as ctx \gset
select is(:'ctx'::jsonb -> 'target' -> 'lot' ->> 'title', 'Brass lamp', 'the lot is the target');
select is(:'ctx'::jsonb -> 'auction' ->> 'id', :'auc', 'with its auction');
select is(:'ctx'::jsonb -> 'report' ->> 'id', :'report', 'and its newest report');
select is(jsonb_path_query_array(:'ctx'::jsonb -> 'similar_items', '$[*].title'), '["Floor lamp"]'::jsonb,
  'library items of the same category');
select is(:'ctx'::jsonb -> 'sold_comps' -> 0 ->> 'final_bid', '30.00', 'archived lots of the category with final bids');
select is(jsonb_path_query_array(:'ctx'::jsonb -> 'past_purchases', '$[*].verdict'), '["regret"]'::jsonb,
  'past purchases with their verdicts');
select is(:'ctx'::jsonb -> 'profile' ->> 'memory_md', 'Has 4 lamps.', 'the profile and memory');

select tests.act_as('rs_b');
select is(public.assistant_context(jsonb_build_object('protocol_version', 2, 'scope', 'lot', 'lot_id', :'lot')) -> 'target',
  'null'::jsonb, 'another user''s lot gives no target');

-- ---------------------------------------------------------------------------------------------
-- Cap and purge (3)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rs_a');
select is((public.assistant_log('{"protocol_version": 2, "peek": true}') ->> 'cap_usd')::numeric, 35::numeric,
  'the cap is the profile''s monthly budget');
select tests.push1(:'dev', tests.change('research_reports', gen_random_uuid(), jsonb_build_object('target_kind', 'item',
  'item_id', :'item', 'kind', 'used', 'effort', 'quick'), tests.hlc(5, :'dev'))) as ignored \gset
select tests.push1(:'dev', tests.change('items', :'item', null, tests.hlc(6, :'dev'), 'purge')) as purged \gset
select ok(not exists (select 1 from public.research_reports where item_id = :'item'),
  'purging an item purges its reports');
select ok((select item_id is null from public.past_purchases where id = :'buy'),
  'a past purchase forgets a purged item');

select * from finish();
rollback;
