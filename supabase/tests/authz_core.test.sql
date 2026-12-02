-- pgtap:authz_core (WP-0.5a): reference ownership (forbidden_reference), field allow-lists
-- (forbidden_field), ops per entity, user_id from auth.uid() only, RPC grants and settings.
begin;
select plan(85);

select tests.create_user('az_a') as a \gset
select tests.create_user('az_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_a2, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as item_a, gen_random_uuid() as coll_a, gen_random_uuid() as asset_a,
       gen_random_uuid() as rem_a, gen_random_uuid() as rev_a, gen_random_uuid() as item_b,
       gen_random_uuid() as coll_b, gen_random_uuid() as rule_b, gen_random_uuid() as asset_b,
       gen_random_uuid() as rem_b, gen_random_uuid() as rev_b \gset
select encode(sha256('az-a'::bytea), 'hex') as sha_a, encode(sha256('az-b'::bytea), 'hex') as sha_b \gset

-- ---------------------------------------------------------------------------------------------
-- Rows for both users, written through sync_push
-- ---------------------------------------------------------------------------------------------

select tests.act_as('az_b');
select tests.register_device(:'dev_b', 'mac') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', :'item_b', '{"type": "product", "captured_by": "mac", "title": "B item"}', tests.hlc(1, :'dev_b')),
  tests.change('collections', :'coll_b', '{"name": "B", "sort_key": "a0"}', tests.hlc(1, :'dev_b')),
  tests.change('tag_rules', :'rule_b', '{"match_kind": "type", "match_value": "product", "tag": "shop"}', tests.hlc(1, :'dev_b')),
  tests.change('assets', :'asset_b', jsonb_build_object('item_id', :'item_b', 'role', 'original',
    'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha_b', 'bucket', 'originals',
    'storage_path', :'b' || '/' || :'sha_b', 'state', 'pending_upload', 'origin_device_id', :'dev_b'), tests.hlc(1, :'dev_b')),
  tests.change('reminders', :'rem_b', jsonb_build_object('item_id', :'item_b', 'kind', 'relative',
    'lead_seconds', 600, 'anchor', 'ends_at'), tests.hlc(1, :'dev_b')),
  tests.change('note_revisions', :'rev_b', jsonb_build_object('item_id', :'item_b', 'device_id', :'dev_b',
    'body_md', 'B note'), tests.hlc(1, :'dev_b'))
)) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a),
  array['applied'], 'user B rows are created');

select tests.act_as('az_a');
select tests.register_device(:'dev_a', 'mac') as ignored \gset
select tests.register_device(:'dev_a2', 'ios') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item_a', '{"type": "product", "captured_by": "mac", "title": "A item"}', tests.hlc(1, :'dev_a')),
  tests.change('collections', :'coll_a', '{"name": "A", "sort_key": "a0"}', tests.hlc(1, :'dev_a')),
  tests.change('assets', :'asset_a', jsonb_build_object('item_id', :'item_a', 'role', 'original',
    'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha_a', 'bucket', 'originals',
    'storage_path', :'a' || '/' || :'sha_a', 'state', 'pending_upload', 'origin_device_id', :'dev_a'), tests.hlc(1, :'dev_a')),
  tests.change('reminders', :'rem_a', jsonb_build_object('item_id', :'item_a', 'kind', 'relative',
    'lead_seconds', 600, 'anchor', 'ends_at'), tests.hlc(1, :'dev_a')),
  tests.change('note_revisions', :'rev_a', jsonb_build_object('item_id', :'item_a', 'device_id', :'dev_a',
    'body_md', 'A note'), tests.hlc(1, :'dev_a')),
  tests.change('product_details', :'item_a', '{"price": 10}', tests.hlc(1, :'dev_a')),
  tests.change('auction_details', :'item_a', '{"kind": "timed", "observed_current_bid": 10}', tests.hlc(1, :'dev_a'))
)) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a),
  array['applied'], 'user A rows are created');

-- ---------------------------------------------------------------------------------------------
-- Cases: each change is pushed alone by user A from dev_a. expect = status:field.
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
create temp table cases (n serial, name text, change jsonb, expect text) on commit drop;
grant select on cases to authenticated;

insert into cases (name, change, expect) values
-- Another user's ids in every reference column, including mixed-owner rows.
('upsert of another user''s item',
  tests.change('items', :'item_b', '{"title": "mine now"}', tests.hlc(5, :'dev_a')), 'forbidden_reference:id'),
('delete of another user''s collection',
  tests.change('collections', :'coll_b', null, tests.hlc(5, :'dev_a'), 'delete'), 'forbidden_reference:id'),
('asset on another user''s item',
  tests.change('assets', gen_random_uuid(), jsonb_build_object('item_id', :'item_b', 'role', 'original',
    'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 1, 'sha256', :'sha_a', 'bucket', 'originals',
    'storage_path', :'a' || '/' || :'sha_a', 'state', 'pending_upload'), tests.hlc(5, :'dev_a')),
  'forbidden_reference:item_id'),
('asset with another user''s origin device',
  tests.change('assets', gen_random_uuid(), jsonb_build_object('item_id', :'item_a', 'role', 'original',
    'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 1, 'sha256', :'sha_a', 'bucket', 'originals',
    'storage_path', :'a' || '/' || :'sha_a', 'state', 'pending_upload', 'origin_device_id', :'dev_b'),
    tests.hlc(5, :'dev_a')),
  'forbidden_reference:origin_device_id'),
('own item into another user''s collection',
  tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'item_a',
    'collection_id', :'coll_b', 'added_at', now()), tests.hlc(5, :'dev_a')), 'forbidden_reference:collection_id'),
('another user''s item into own collection',
  tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'item_b',
    'collection_id', :'coll_a', 'added_at', now()), tests.hlc(5, :'dev_a')), 'forbidden_reference:item_id'),
('tag from another user''s rule',
  tests.change('item_tags', gen_random_uuid(), jsonb_build_object('item_id', :'item_a', 'tag', 'shop',
    'tag_norm', 'shop', 'source', 'rule', 'rule_id', :'rule_b', 'added_at', now()), tests.hlc(5, :'dev_a')),
  'forbidden_reference:rule_id'),
('revision with another user''s parent',
  tests.change('note_revisions', gen_random_uuid(), jsonb_build_object('item_id', :'item_a',
    'parent_rev_id', :'rev_b', 'device_id', :'dev_a', 'body_md', 'x'), tests.hlc(5, :'dev_a')),
  'forbidden_reference:parent_rev_id'),
('revision resolving another user''s revision',
  tests.change('note_revisions', gen_random_uuid(), jsonb_build_object('item_id', :'item_a',
    'resolves', jsonb_build_array(:'rev_a', :'rev_b'), 'device_id', :'dev_a', 'body_md', 'x'), tests.hlc(5, :'dev_a')),
  'forbidden_reference:resolves'),
('revision from another user''s device',
  tests.change('note_revisions', gen_random_uuid(), jsonb_build_object('item_id', :'item_a',
    'device_id', :'dev_b', 'body_md', 'x'), tests.hlc(5, :'dev_a')), 'forbidden_reference:device_id'),
('link to another user''s item',
  tests.change('item_links', gen_random_uuid(), jsonb_build_object('item_id', :'item_a',
    'related_item_id', :'item_b', 'relation', 'comparable'), tests.hlc(5, :'dev_a')),
  'forbidden_reference:related_item_id'),
('product details for another user''s item',
  tests.change('product_details', :'item_b', '{"price": 1}', tests.hlc(5, :'dev_a')), 'forbidden_reference:id'),
('gallery with another user''s asset',
  tests.change('product_details', :'item_a', jsonb_build_object('gallery', jsonb_build_array(:'asset_a', :'asset_b')),
    tests.hlc(5, :'dev_a')), 'forbidden_reference:gallery'),
('reminder on another user''s item',
  tests.change('reminders', gen_random_uuid(), jsonb_build_object('item_id', :'item_b', 'kind', 'absolute'),
    tests.hlc(5, :'dev_a')), 'forbidden_reference:item_id'),
('reminder for another user''s device',
  tests.change('reminders', gen_random_uuid(), jsonb_build_object('item_id', :'item_a', 'kind', 'absolute',
    'devices', jsonb_build_array(:'dev_a', :'dev_b')), tests.hlc(5, :'dev_a')), 'forbidden_reference:devices'),
('schedule state for another device of the same user',
  tests.change('reminder_schedule_state', gen_random_uuid(), jsonb_build_object('reminder_id', :'rem_a',
    'device_id', :'dev_a2', 'scheduled_rev', 1), tests.hlc(5, :'dev_a')), 'forbidden_reference:device_id'),
('schedule state for another user''s reminder',
  tests.change('reminder_schedule_state', gen_random_uuid(), jsonb_build_object('reminder_id', :'rem_b',
    'device_id', :'dev_a', 'scheduled_rev', 1), tests.hlc(5, :'dev_a')), 'forbidden_reference:reminder_id'),
('settings row of another user',
  tests.change('user_settings', :'b', '{"home_label": "x"}', tests.hlc(5, :'dev_a')), 'forbidden_reference:id'),
('settings with another user''s default collection',
  tests.change('user_settings', :'a', jsonb_build_object('default_collection_id', :'coll_b'), tests.hlc(5, :'dev_a')),
  'forbidden_reference:default_collection_id'),
('cover from another user''s asset',
  tests.change('items', :'item_a', jsonb_build_object('cover_asset_id', :'asset_b'), tests.hlc(5, :'dev_a')),
  'forbidden_reference:cover_asset_id'),
('cover that does not exist',
  tests.change('items', :'item_a', jsonb_build_object('cover_asset_id', gen_random_uuid()), tests.hlc(5, :'dev_a')),
  'forbidden_reference:cover_asset_id'),
('collection rule for another user''s collection',
  tests.change('tag_rules', gen_random_uuid(), jsonb_build_object('match_kind', 'collection',
    'match_value', :'coll_b', 'tag', 'x'), tests.hlc(5, :'dev_a')), 'forbidden_reference:match_value'),
('collection under another user''s collection',
  tests.change('collections', gen_random_uuid(), jsonb_build_object('name', 'x', 'sort_key', 'a1',
    'parent_id', :'coll_b'), tests.hlc(5, :'dev_a')), 'forbidden_reference:parent_id'),
-- Server-maintained, system and unknown fields.
('items.body_md', tests.change('items', :'item_a', '{"body_md": "x"}', tests.hlc(6, :'dev_a')), 'forbidden_field:body_md'),
('items.conflict', tests.change('items', :'item_a', '{"conflict": true}', tests.hlc(6, :'dev_a')), 'forbidden_field:conflict'),
('items.purged_at', tests.change('items', :'item_a', jsonb_build_object('purged_at', now()), tests.hlc(6, :'dev_a')),
  'forbidden_field:purged_at'),
('items.search', tests.change('items', :'item_a', '{"search": "x"}', tests.hlc(6, :'dev_a')), 'forbidden_field:search'),
('items.seq', tests.change('items', :'item_a', '{"seq": 99}', tests.hlc(6, :'dev_a')), 'forbidden_field:seq'),
('items.deleted_at', tests.change('items', :'item_a', jsonb_build_object('deleted_at', now()), tests.hlc(6, :'dev_a')),
  'forbidden_field:deleted_at'),
('items.field_versions', tests.change('items', :'item_a', '{"field_versions": {}}', tests.hlc(6, :'dev_a')),
  'forbidden_field:field_versions'),
('items.created_at', tests.change('items', :'item_a', jsonb_build_object('created_at', now()), tests.hlc(6, :'dev_a')),
  'forbidden_field:created_at'),
('unknown column', tests.change('items', :'item_a', '{"nope": 1}', tests.hlc(6, :'dev_a')), 'forbidden_field:nope'),
('product_details.seen_price', tests.change('product_details', :'item_a', '{"seen_price": 1}', tests.hlc(6, :'dev_a')),
  'forbidden_field:seen_price'),
('product_details.polish_state', tests.change('product_details', :'item_a', '{"polish_state": "ready"}', tests.hlc(6, :'dev_a')),
  'forbidden_field:polish_state'),
('auction_details.next_refresh_at', tests.change('auction_details', :'item_a',
  jsonb_build_object('next_refresh_at', now()), tests.hlc(6, :'dev_a')), 'forbidden_field:next_refresh_at'),
('auction_details.refresh_state', tests.change('auction_details', :'item_a', '{"refresh_state": "ok"}', tests.hlc(6, :'dev_a')),
  'forbidden_field:refresh_state'),
('auction_details.observed_* after create', tests.change('auction_details', :'item_a',
  '{"observed_current_bid": 99}', tests.hlc(6, :'dev_a')), 'forbidden_field:observed_current_bid'),
('reminders.fire_at', tests.change('reminders', :'rem_a', jsonb_build_object('fire_at', now()), tests.hlc(6, :'dev_a')),
  'forbidden_field:fire_at'),
('reminders.occurrence_rev', tests.change('reminders', :'rem_a', '{"occurrence_rev": 2}', tests.hlc(6, :'dev_a')),
  'forbidden_field:occurrence_rev'),
('assets.job_id', tests.change('assets', gen_random_uuid(), jsonb_build_object('item_id', :'item_a', 'role', 'thumbnail',
  'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 1, 'sha256', :'sha_a', 'bucket', 'derived',
  'storage_path', :'a' || '/' || :'sha_a', 'state', 'pending_upload', 'job_id', gen_random_uuid()), tests.hlc(6, :'dev_a')),
  'forbidden_field:job_id'),
('asset created as uploaded', tests.change('assets', gen_random_uuid(), jsonb_build_object('item_id', :'item_a',
  'role', 'thumbnail', 'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 1, 'sha256', :'sha_a',
  'bucket', 'derived', 'storage_path', :'a' || '/' || :'sha_a', 'state', 'uploaded'), tests.hlc(6, :'dev_a')),
  'forbidden_field:state'),
('reading_content created as available', tests.change('reading_content', :'item_a', '{"state": "available"}',
  tests.hlc(6, :'dev_a')), 'forbidden_field:state'),
('transcripts created as available', tests.change('transcripts', :'item_a', '{"state": "available"}',
  tests.hlc(6, :'dev_a')), 'forbidden_field:state'),
('items.type changed after create', tests.change('items', :'item_a', '{"type": "image"}', tests.hlc(6, :'dev_a')),
  'forbidden_field:type'),
('assets.mime changed after create', tests.change('assets', :'asset_a', '{"mime": "image/png"}', tests.hlc(6, :'dev_a')),
  'forbidden_field:mime'),
-- Ops that clients cannot send for an entity.
('devices through sync_push', tests.change('devices', :'dev_a', '{"name": "x"}', tests.hlc(7, :'dev_a')), 'invalid:'),
('devices register op through sync_push', tests.change('devices', :'dev_a', '{"name": "x"}', tests.hlc(7, :'dev_a'), 'register'),
  'invalid:'),
('price_observations upsert', tests.change('price_observations', gen_random_uuid(), jsonb_build_object('item_id', :'item_a',
  'observed_at', now(), 'amount', 1, 'currency', 'USD', 'kind', 'visit'), tests.hlc(7, :'dev_a')), 'invalid:'),
('reminder_deliveries upsert', tests.change('reminder_deliveries', gen_random_uuid(), '{"state": "queued"}',
  tests.hlc(7, :'dev_a')), 'invalid:'),
('assets delete', tests.change('assets', :'asset_a', null, tests.hlc(7, :'dev_a'), 'delete'), 'invalid:'),
('restore of another user''s item', tests.change('items', :'item_b', null, tests.hlc(7, :'dev_a'), 'restore'),
  'forbidden_reference:id'),
('purge of another user''s item', tests.change('items', :'item_b', null, tests.hlc(7, :'dev_a'), 'purge'),
  'forbidden_reference:id'),
('restore of a collection', tests.change('collections', :'coll_a', null, tests.hlc(7, :'dev_a'), 'restore'), 'invalid:'),
('report without an observation (WP-3.3)', tests.change('product_details', :'item_a', null, tests.hlc(7, :'dev_a'), 'report'),
  'invalid:observation'),
('rerun on another user''s item', jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', 'jobs',
  'op', 'rerun', 'item_id', :'item_b', 'kind', 'polish'), 'forbidden_reference:item_id'),
('rerun with entity items', tests.change('items', :'item_a', null, tests.hlc(7, :'dev_a'), 'rerun'), 'invalid:');

select tests.act_as_postgres();
select count(*) as log_before from app_private.change_log where user_id = :'a' \gset
select count(*) as receipts_before from app_private.change_receipts where user_id = :'a' \gset

select tests.act_as('az_a');
select is((x.r ->> 'status') || ':' || coalesce(x.r ->> 'field', ''), c.expect, c.name)
from (select * from cases order by n) c, lateral (select tests.push1(:'dev_a', c.change) as r) x;

-- ---------------------------------------------------------------------------------------------
-- Rejected changes write nothing
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select is((select count(*) from app_private.change_log where user_id = :'a'), :'log_before'::bigint,
  'rejected changes add no change_log entry');
select is((select count(*) from app_private.change_receipts where user_id = :'a'), :'receipts_before'::bigint,
  'rejected changes write no receipt');
select results_eq(
  format('select title, cover_asset_id from public.items where id = %L', :'item_a'),
  $$values ('A item'::text, null::uuid)$$, 'user A''s item is unchanged');
-- Device, six rows and the item body that rev_b sets (0.5c).
select is(
  (select count(*) from app_private.change_log where user_id = :'b'), 8::bigint, 'user B''s log is unchanged');

-- ---------------------------------------------------------------------------------------------
-- Allowed exceptions and the user_id rule
-- ---------------------------------------------------------------------------------------------

select tests.act_as('az_a');
select is(tests.push1(:'dev_a2', tests.change('assets', :'asset_a', '{"state": "failed"}', tests.hlc(8, :'dev_a2'))) ->> 'field',
  'state', 'only the origin device may mark an asset failed');
select is(tests.push1(:'dev_a', tests.change('assets', :'asset_a', '{"state": "failed"}', tests.hlc(8, :'dev_a'))) ->> 'status',
  'applied', 'the origin device marks its asset failed');
select is((select state from public.assets where id = :'asset_a'), 'failed', 'the asset state is failed');
select is(tests.push1(:'dev_a', tests.change('items', :'item_a', '{"type": "product"}', tests.hlc(9, :'dev_a'))) ->> 'status',
  'applied', 'a create-only field that matches the row is accepted');

select gen_random_uuid() as item_c \gset
select is(tests.push1(:'dev_a', tests.change('items', :'item_c',
  jsonb_build_object('type', 'note', 'captured_by', 'mac', 'user_id', :'b'), tests.hlc(10, :'dev_a'))) ->> 'status',
  'applied', 'a user_id in the payload does not block the change');
select is((select user_id from public.items where id = :'item_c'), :'a'::uuid, 'user_id comes from auth.uid()');

-- An uploaded asset stays uploaded: a later failed from the origin device is a no-op.
select gen_random_uuid() as asset_up, gen_random_uuid() as rule_a,
       encode(sha256('az-up'::bytea), 'hex') as sha_up \gset
select tests.push1(:'dev_a', tests.change('assets', :'asset_up', jsonb_build_object('item_id', :'item_a',
  'role', 'thumbnail', 'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 1, 'sha256', :'sha_up',
  'bucket', 'derived', 'storage_path', :'a' || '/' || :'sha_up', 'state', 'pending_upload',
  'origin_device_id', :'dev_a'), tests.hlc(11, :'dev_a'))) as ignored \gset
select tests.act_as_postgres();
select app_private.apply_change(:'a', 'assets', :'asset_up', 'upsert', '{"fields": {"state": "uploaded"}}', 'system')
  as ignored \gset
select tests.act_as('az_a');
select is(tests.push1(:'dev_a', tests.change('assets', :'asset_up', '{"state": "failed"}',
  tests.hlc(12, :'dev_a', 60000))) ->> 'status', 'applied', 'failed for an uploaded asset is acknowledged');
select is((select state from public.assets where id = :'asset_up'), 'uploaded', 'an uploaded asset stays uploaded');

-- A collection rule never ends up with another user's collection id, also when kind and value
-- resolve last-writer-wins differently (kind loses, value wins).
select tests.push1(:'dev_a', tests.change('tag_rules', :'rule_a', jsonb_build_object('match_kind', 'collection',
  'match_value', :'coll_a', 'tag', 'a'), tests.hlc(13, :'dev_a'))) as ignored \gset
select is(
  (select (r ->> 'status') || ':' || (r ->> 'field') from tests.push1(:'dev_a', jsonb_build_object(
     'client_change_id', gen_random_uuid(), 'entity', 'tag_rules', 'id', :'rule_a', 'op', 'upsert',
     'fields', jsonb_build_object('match_kind', 'domain', 'match_value', :'coll_b'),
     'versions', jsonb_build_object('match_kind', tests.hlc(1, :'dev_a'), 'match_value', tests.hlc(14, :'dev_a'))))
   as r),
  'forbidden_reference:match_value', 'a split merge cannot put another user''s collection id in a collection rule');
select results_eq(
  format('select match_kind, match_value from public.tag_rules where id = %L', :'rule_a'),
  format('values (%L::text, %L::text)', 'collection', :'coll_a'), 'the collection rule is unchanged');

select throws_ok(
  format($$select tests.push(%L, '[]'::jsonb)$$, :'dev_b'), '22023', null,
  'a push naming another user''s device is rejected');
select throws_ok(
  format($$select tests.push(%L, '[]'::jsonb)$$, gen_random_uuid()), '22023', null,
  'a push naming an unregistered device is rejected');
select is(
  tests.register_device(:'dev_b', 'mac') ->> 'status', 'forbidden_reference',
  'register_device rejects another user''s device id');
select throws_ok(
  $$select app_private.apply_change(auth.uid(), 'items', gen_random_uuid(), 'upsert', '{}', 'system')$$,
  '42501', null, 'authenticated cannot call apply_change');

-- ---------------------------------------------------------------------------------------------
-- Grants and function settings (02 §1)
-- ---------------------------------------------------------------------------------------------

\set rpcs '{public.sync_push(jsonb),public.sync_pull(jsonb),public.sync_snapshot(jsonb),public.register_device(jsonb),public.asset_mark_uploaded(jsonb),public.delete_account(jsonb)}'
\set worker_rpcs '{public.job_claim(jsonb),public.job_heartbeat(jsonb),public.job_complete(jsonb),public.job_fail(jsonb),public.queue_depths(jsonb),public.storage_gc_candidates(jsonb),public.storage_gc_done(jsonb),public.account_deletion_next(jsonb),public.account_deletion_update(jsonb),public.purge_account_rows(jsonb)}'

select tests.act_as_postgres();
select is(
  array(select f from unnest(:'rpcs'::text[]) f where not has_function_privilege('authenticated', f, 'EXECUTE')),
  '{}'::text[], 'authenticated may execute the client RPCs');
select is(
  array(select f from unnest(:'rpcs'::text[]) f
        where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('public', f, 'EXECUTE')),
  '{}'::text[], 'anon and public may not execute the client RPCs');
select is(
  array(select f from unnest(:'rpcs'::text[]) f where has_function_privilege('service_role', f, 'EXECUTE')),
  '{}'::text[], 'service_role may not execute the client RPCs');
select is(
  array(select p.oid::regprocedure::text from pg_proc p
        where p.oid = any(:'rpcs'::regprocedure[])
          and not (p.prosecdef and p.proconfig @> array['search_path=""', 'statement_timeout=30s'])),
  '{}'::text[], 'the client RPCs are SECURITY DEFINER with an empty search_path and a 30 s timeout');
select is(
  array(select f from unnest(:'worker_rpcs'::text[]) f where not has_function_privilege('service_role', f, 'EXECUTE')),
  '{}'::text[], 'service_role may execute the worker RPCs');
select is(
  array(select f from unnest(:'worker_rpcs'::text[]) f
        where has_function_privilege('authenticated', f, 'EXECUTE') or has_function_privilege('anon', f, 'EXECUTE')
           or has_function_privilege('public', f, 'EXECUTE')),
  '{}'::text[], 'authenticated, anon and public may not execute the worker RPCs');
select is(
  array(select p.oid::regprocedure::text from pg_proc p
        where p.oid = any(:'worker_rpcs'::regprocedure[])
          and not (p.prosecdef and p.proconfig @> array['search_path=""', 'statement_timeout=30s'])),
  '{}'::text[], 'the worker RPCs are SECURITY DEFINER with an empty search_path and a 30 s timeout');

select tests.act_as_anon();
select throws_ok($$select public.sync_pull('{"protocol_version": 1}')$$, '42501', null, 'anon cannot call sync_pull');
select tests.act_as_postgres();
select throws_ok($$select public.sync_pull('{"protocol_version": 1}')$$, '42501', 'not signed in',
  'a call without auth.uid() is rejected');

select * from finish();
rollback;
