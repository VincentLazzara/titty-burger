-- pgtap:schema_rls (WP-0.4): tables, RLS, grants, composite keys, Storage, queues, Realtime
-- and the app_private helpers from migrations 0001-0004.
begin;
select plan(243);

\set public_tables '{items,devices,collections,tag_rules,assets,item_collections,item_tags,note_revisions,item_links,product_details,auction_details,price_observations,reminders,reminder_deliveries,reading_content,transcripts,user_settings,reminder_schedule_state,auctions,auction_lots,item_attributes,assistant_calls,research_reports,plan_entries,assistant_profile,past_purchases,page_blocks,collection_places,stacks,collection_media}'
\set private_tables '{sync_counters,change_log,change_receipts,jobs,refresh_leases,account_deletions,apns_jwt_cache,push_subscriptions,push_alerts_sent,ai_title_settings,signup_allowlist,cutout_calls}'

-- ---------------------------------------------------------------------------------------------
-- Structure (16)
-- ---------------------------------------------------------------------------------------------

select tables_are('public', :'public_tables'::name[], 'public has exactly the synced and push-only tables');
select tables_are('app_private', :'private_tables'::name[], 'app_private has exactly the server-only tables');

select is(
  array(
    select c.oid::regclass::text from pg_class c
    where c.relnamespace in ('public'::regnamespace, 'app_private'::regnamespace)
      and c.relkind in ('r', 'p') and not c.relrowsecurity
    order by 1),
  '{}'::text[], 'RLS is on for every table in public and app_private'
);

select is(
  array(
    select c.oid::regclass::text from pg_class c
    where c.relnamespace in ('public'::regnamespace, 'app_private'::regnamespace) and c.relkind in ('r', 'p')
      and (has_any_column_privilege('authenticated', c.oid, 'INSERT')
        or has_any_column_privilege('authenticated', c.oid, 'UPDATE')
        or has_any_column_privilege('authenticated', c.oid, 'REFERENCES')
        or has_table_privilege('authenticated', c.oid, 'DELETE')
        or has_table_privilege('authenticated', c.oid, 'TRUNCATE')
        or has_table_privilege('authenticated', c.oid, 'TRIGGER')
        or has_table_privilege('authenticated', c.oid, 'MAINTAIN'))
    order by 1),
  '{}'::text[], 'authenticated has no write privilege on any table'
);

select is(
  array(
    select t from unnest(:'public_tables'::text[]) t
    where not has_table_privilege('authenticated', format('public.%I', t), 'SELECT')
    order by 1),
  '{}'::text[], 'authenticated has SELECT on every public table'
);

select is(
  array(
    select c.oid::regclass::text from pg_class c
    where c.relnamespace = 'app_private'::regnamespace and c.relkind in ('r', 'p')
      and (has_any_column_privilege('authenticated', c.oid, 'SELECT')
        or has_any_column_privilege('service_role', c.oid, 'SELECT'))
    order by 1),
  '{}'::text[], 'authenticated and service_role cannot read app_private tables'
);

select ok(
  not has_schema_privilege('authenticated', 'app_private', 'USAGE')
  and not has_schema_privilege('anon', 'app_private', 'USAGE')
  and not has_schema_privilege('public', 'app_private', 'USAGE'),
  'anon and authenticated have no USAGE on schema app_private'
);

select is(
  array(
    select c.oid::regclass::text from pg_class c
    where c.relnamespace in ('public'::regnamespace, 'app_private'::regnamespace) and c.relkind in ('r', 'p')
      and (has_any_column_privilege('anon', c.oid, 'SELECT')
        or has_any_column_privilege('anon', c.oid, 'INSERT')
        or has_any_column_privilege('anon', c.oid, 'UPDATE')
        or has_any_column_privilege('anon', c.oid, 'REFERENCES')
        or has_table_privilege('anon', c.oid, 'DELETE')
        or has_table_privilege('anon', c.oid, 'TRUNCATE')
        or has_table_privilege('anon', c.oid, 'TRIGGER')
        or has_table_privilege('anon', c.oid, 'MAINTAIN'))
    order by 1),
  '{}'::text[], 'anon has no privilege on any table'
);

select is(
  array(
    select t from unnest(:'public_tables'::text[]) t
    where (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t) <> 1
      or not exists (
        select 1 from pg_policies p
        where p.schemaname = 'public' and p.tablename = t and p.cmd = 'SELECT'
          and p.permissive = 'PERMISSIVE' and p.roles = '{authenticated}'
          and p.qual = '(user_id = ( SELECT auth.uid() AS uid))')
    order by 1),
  '{}'::text[], 'every public table has one policy: SELECT for authenticated where user_id = auth.uid()'
);

select is(
  array(
    select c.conrelid::regclass::text || '.' || c.conname from pg_constraint c
    where c.contype = 'f'
      and c.connamespace in ('public'::regnamespace, 'app_private'::regnamespace)
      and c.confrelid <> 'auth.users'::regclass
      and not (
        cardinality(c.conkey) = 2
        and (select attname from pg_attribute where attrelid = c.conrelid and attnum = c.conkey[1]) = 'user_id'
        and (select attname from pg_attribute where attrelid = c.confrelid and attnum = c.confkey[1]) = 'user_id')
    order by 1),
  '{}'::text[], 'every foreign key between user tables is composite and starts with user_id'
);

select ok(
  not exists (
    select 1 from pg_constraint c
    where c.conrelid = 'public.items'::regclass and c.contype = 'f'
      and c.conkey @> array[(select attnum from pg_attribute
                             where attrelid = 'public.items'::regclass and attname = 'cover_asset_id')])
  , 'items.cover_asset_id has no foreign key'
);

select is(
  array(
    select t from unnest(:'public_tables'::text[]) t
    where not exists (select 1 from pg_indexes i
                      where i.schemaname = 'public' and i.tablename = t
                        and i.indexdef like '% USING btree (user_id, seq)')
       or not exists (select 1 from pg_indexes i
                      where i.schemaname = 'public' and i.tablename = t
                        and i.indexdef like 'CREATE UNIQUE INDEX % USING btree (user_id, id)')
    order by 1),
  '{}'::text[], 'every public table has an index on (user_id, seq) and a unique key on (user_id, id)'
);

select is(
  array(
    select i.tablename::text from pg_indexes i
    where i.schemaname = 'public' and i.indexdef like '% USING gin (search)'
    order by 1),
  array['items', 'reading_content', 'transcripts'], 'the generated search columns have GIN indexes'
);

select is(
  array(
    select p.oid::regprocedure::text from pg_proc p
    where p.pronamespace = 'app_private'::regnamespace
      and (has_function_privilege('public', p.oid, 'EXECUTE')
        or has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE')
        or has_function_privilege('service_role', p.oid, 'EXECUTE'))
    order by 1),
  '{}'::text[], 'no app_private function is executable by public, anon, authenticated or service_role'
);

-- Default privileges apply to objects that later migrations create.
create function public.schema_rls_probe() returns int language sql as 'select 1';
create function app_private.schema_rls_probe() returns int language sql as 'select 1';
create table public.schema_rls_probe (x int);
select ok(
  not has_function_privilege('public', 'public.schema_rls_probe()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.schema_rls_probe()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.schema_rls_probe()', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.schema_rls_probe()', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.schema_rls_probe()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.schema_rls_probe()', 'EXECUTE'),
  'a new function gets no EXECUTE grant for public, anon, authenticated or service_role'
);
select ok(
  not has_table_privilege('anon', 'public.schema_rls_probe', 'SELECT')
  and not has_table_privilege('authenticated', 'public.schema_rls_probe', 'SELECT')
  and not has_table_privilege('authenticated', 'public.schema_rls_probe', 'INSERT'),
  'a new public table gets no grant for anon or authenticated'
);
drop table public.schema_rls_probe;
drop function public.schema_rls_probe();
drop function app_private.schema_rls_probe();

-- ---------------------------------------------------------------------------------------------
-- Data: one row in every table for each of two users, written as postgres (bypasses RLS).
-- ---------------------------------------------------------------------------------------------

create function pg_temp.seed(p_uid uuid) returns void
language plpgsql
as $$
declare
  v_device uuid := gen_random_uuid();
  v_item uuid := gen_random_uuid();
  v_collection uuid := gen_random_uuid();
  v_rule uuid := gen_random_uuid();
  v_asset uuid := gen_random_uuid();
  v_reminder uuid := gen_random_uuid();
  v_auction uuid := gen_random_uuid();
  v_block uuid := gen_random_uuid();
  v_sha text := encode(sha256(convert_to(p_uid::text, 'UTF8')), 'hex');
begin
  insert into public.devices (id, user_id, seq, platform, apns_token)
  values (v_device, p_uid, 1, 'mac', 'token-' || p_uid);
  insert into public.items (id, user_id, seq, type, captured_by, title, source_domain)
  values (v_item, p_uid, 2, 'product', 'mac', 'Walnut side table', 'example.com');
  insert into public.collections (id, user_id, seq, name, sort_key)
  values (v_collection, p_uid, 3, 'Furniture', 'a0');
  insert into public.tag_rules (id, user_id, seq, match_kind, match_value, tag)
  values (v_rule, p_uid, 4, 'type', 'product', 'shopping');
  insert into public.assets (id, user_id, seq, item_id, role, acquisition, mime, bytes, sha256, bucket,
                             storage_path, state, origin_device_id)
  values (v_asset, p_uid, 5, v_item, 'original', 'page_local', 'image/jpeg', 1024, v_sha, 'originals',
          p_uid::text || '/' || v_sha, 'pending_upload', v_device);
  insert into public.item_collections (id, user_id, seq, item_id, collection_id, added_at)
  values (gen_random_uuid(), p_uid, 6, v_item, v_collection, now());
  insert into public.item_tags (id, user_id, seq, item_id, tag, tag_norm, source, rule_id, added_at)
  values (gen_random_uuid(), p_uid, 7, v_item, 'Shopping', 'shopping', 'rule', v_rule, now());
  insert into public.note_revisions (id, user_id, seq, item_id, device_id, body_md)
  values (gen_random_uuid(), p_uid, 8, v_item, v_device, 'Measure the hallway');
  insert into public.item_links (id, user_id, seq, item_id, url, relation)
  values (gen_random_uuid(), p_uid, 9, v_item, 'https://example.com/other', 'comparable');
  insert into public.product_details (id, user_id, seq, site, price, currency)
  values (v_item, p_uid, 10, 'generic', 129.00, 'USD');
  insert into public.auction_details (id, user_id, seq, kind, last_refreshed_by)
  values (v_item, p_uid, 11, 'timed', v_device);
  insert into public.price_observations (id, user_id, seq, item_id, observed_at, amount, currency, kind, device_id)
  values (gen_random_uuid(), p_uid, 12, v_item, now(), 129.00, 'USD', 'visit', v_device);
  insert into public.reminders (id, user_id, seq, item_id, kind, lead_seconds, anchor)
  values (v_reminder, p_uid, 13, v_item, 'relative', 1800, 'ends_at');
  insert into public.reminder_deliveries (id, user_id, seq, reminder_id, occurrence_rev, device_id, channel, state)
  values (gen_random_uuid(), p_uid, 14, v_reminder, 1, v_device, 'local_expected', 'queued');
  insert into public.reminder_schedule_state (id, user_id, seq, reminder_id, device_id, scheduled_rev)
  values (gen_random_uuid(), p_uid, 15, v_reminder, v_device, 1);
  insert into public.reading_content (id, user_id, seq, state, content_text)
  values (v_item, p_uid, 16, 'available', 'A guide to hallway furniture');
  insert into public.transcripts (id, user_id, seq, state)
  values (v_item, p_uid, 17, 'queued');
  insert into public.user_settings (id, user_id, seq, default_collection_id)
  values (p_uid, p_uid, 18, v_collection);
  insert into public.auctions (id, user_id, seq, site, url, last_pulled_by)
  values (v_auction, p_uid, 18, 'hibid', 'https://example.hibid.com/catalog/1', v_device);
  insert into public.auction_lots (id, user_id, seq, auction_id, lot_number, item_id)
  values (gen_random_uuid(), p_uid, 18, v_auction, '1', v_item);
  insert into public.item_attributes (id, user_id, seq, attributes)
  values (v_item, p_uid, 18, '{"category": "table"}');
  insert into public.assistant_calls (id, user_id, seq, mode, model, input_tokens, output_tokens, cost_usd, at)
  values (gen_random_uuid(), p_uid, 18, 'tag', 'claude-haiku-5-5', 1, 1, 0, now());
  insert into public.research_reports (id, user_id, seq, target_kind, item_id, kind, effort)
  values (gen_random_uuid(), p_uid, 18, 'item', v_item, 'new', 'quick');
  insert into public.plan_entries (id, user_id, seq, target_kind, item_id, tier, sort_key)
  values (gen_random_uuid(), p_uid, 18, 'item', v_item, 'A', 'a0');
  insert into public.assistant_profile (id, user_id, seq, profile_md) values (p_uid, p_uid, 18, 'About us');
  insert into public.past_purchases (id, user_id, seq, title, verdict, item_id)
  values (gen_random_uuid(), p_uid, 18, 'Mirror', 'glad', v_item);
  insert into public.page_blocks (id, user_id, seq, collection_id, kind, block_props)
  values (v_block, p_uid, 18, v_collection, 'row', '{"title": "Hall"}');
  insert into public.collection_places (id, user_id, seq, collection_id, item_id, block_id, sort_key)
  values (gen_random_uuid(), p_uid, 18, v_collection, v_item, v_block, 'a0');
  insert into public.stacks (id, user_id, seq, name, cover_item_id)
  values (gen_random_uuid(), p_uid, 18, 'Side tables', v_item);
  update public.items set stack_key = 'V',
    stack_id = (select s.id from public.stacks s where s.user_id = p_uid) where id = v_item;
  insert into public.collection_media (id, user_id, seq, collection_id, role, mime, bytes, sha256, bucket,
    storage_path, state)
  values (gen_random_uuid(), p_uid, 18, v_collection, 'cover', 'image/png', 10, repeat('c', 64), 'originals',
    p_uid || '/' || repeat('c', 64), 'uploaded');
  insert into app_private.sync_counters (user_id, next_seq) values (p_uid, 19);
  insert into app_private.change_log (user_id, seq, entity, entity_id, op, actor)
  values (p_uid, 18, 'user_settings', p_uid, 'upsert', 'device:' || v_device);
  insert into app_private.change_receipts (user_id, client_change_id, seq, status)
  values (p_uid, gen_random_uuid(), 18, 'applied');
  insert into app_private.jobs (user_id, kind, item_id, input_key, state, waiting_since)
  values (p_uid, 'polish', v_item, 'asset:' || v_asset, 'waiting_for_input', now());
  insert into app_private.refresh_leases (item_id, user_id, device_id, token, until)
  values (v_item, p_uid, v_device, gen_random_uuid(), now() + interval '5 minutes');
  insert into app_private.account_deletions (user_id, state) values (p_uid, 'requested');
end;
$$;

select tests.create_user('schema_rls_alice') as alice \gset
select tests.create_user('schema_rls_bob') as bob \gset
select pg_temp.seed(:'alice'::uuid) as seeded_alice \gset
select pg_temp.seed(:'bob'::uuid) as seeded_bob \gset
insert into app_private.apns_jwt_cache (id, jwt, issued_at) values ('schema_rls', 'jwt', now());

select id as bob_item from public.items where user_id = :'bob' \gset
select id as bob_collection from public.collections where user_id = :'bob' \gset
select id as bob_revision from public.note_revisions where user_id = :'bob' \gset
select id as bob_device from public.devices where user_id = :'bob' \gset
select id as alice_item from public.items where user_id = :'alice' \gset
select id as alice_device from public.devices where user_id = :'alice' \gset
insert into public.items (id, user_id, seq, type, captured_by)
values (gen_random_uuid(), :'bob', 19, 'video', 'mac') returning id as bob_bare_item \gset

select is(
  array(
    select t from unnest(:'public_tables'::text[]) t, unnest(array[:'alice', :'bob']) u
    where (xpath('/row/c/text()', query_to_xml(
             format('select count(*) as c from public.%I where user_id = %L', t, u), false, true, '')))[1]::text = '0'
    order by 1),
  '{}'::text[], 'setup: both users have rows in every public table'
);

-- ---------------------------------------------------------------------------------------------
-- User A cannot read user B's rows (18), and cannot write any table (54 + 7)
-- ---------------------------------------------------------------------------------------------

select tests.act_as(:'alice'::uuid);

select results_eq(
  format('select distinct user_id from public.%I', t),
  format('values (%L::uuid)', :'alice'),
  format('alice reads her own %s rows and none of bob''s', t)
) from unnest(:'public_tables'::text[]) t;

select throws_ok(
  format('insert into public.%I (id, user_id, seq) values (gen_random_uuid(), %L, 1)', t, :'alice'),
  '42501', null, format('authenticated cannot insert into %s', t)
) from unnest(:'public_tables'::text[]) t;

select throws_ok(
  format('update public.%I set seq = seq', t),
  '42501', null, format('authenticated cannot update %s', t)
) from unnest(:'public_tables'::text[]) t;

select throws_ok(
  format('delete from public.%I', t),
  '42501', null, format('authenticated cannot delete from %s', t)
) from unnest(:'public_tables'::text[]) t;

select throws_ok(
  format('select 1 from app_private.%I', t),
  '42501', null, format('authenticated cannot read app_private.%s', t)
) from unnest(:'private_tables'::text[]) t;

-- ---------------------------------------------------------------------------------------------
-- anon reads nothing (18 + 7)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_anon();

select throws_ok(
  format('select 1 from public.%I', t),
  '42501', null, format('anon cannot read %s', t)
) from unnest(:'public_tables'::text[]) t;

select throws_ok(
  format('select 1 from app_private.%I', t),
  '42501', null, format('anon cannot read app_private.%s', t)
) from unnest(:'private_tables'::text[]) t;

-- ---------------------------------------------------------------------------------------------
-- Composite keys reject a parent of another user (11). Written as postgres, so RLS is not the guard.
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();

select throws_ok(
  format($q$insert into public.assets (id, user_id, seq, item_id, role, acquisition, mime, bytes, sha256,
            bucket, storage_path, state)
            values (gen_random_uuid(), %1$L, 100, %2$L, 'thumbnail', 'page_local', 'image/jpeg', 1, repeat('a', 64),
            'derived', %1$L || '/' || repeat('a', 64), 'pending_upload')$q$, :'alice', :'bob_item'),
  '23503', null, 'an asset cannot point at another user''s item'
);
select throws_ok(
  format($q$insert into public.item_collections (id, user_id, seq, item_id, collection_id, added_at)
            values (gen_random_uuid(), %L, 100, %L, %L, now())$q$, :'alice', :'alice_item', :'bob_collection'),
  '23503', null, 'a membership cannot point at another user''s collection'
);
select throws_ok(
  format($q$insert into public.collections (id, user_id, seq, name, sort_key, parent_id)
            values (gen_random_uuid(), %L, 100, 'Nested', 'b0', %L)$q$, :'alice', :'bob_collection'),
  '23503', null, 'a collection cannot have another user''s parent'
);
select throws_ok(
  format($q$insert into public.note_revisions (id, user_id, seq, item_id, device_id, body_md, parent_rev_id)
            values (gen_random_uuid(), %L, 100, %L, %L, 'x', %L)$q$,
         :'alice', :'alice_item', :'alice_device', :'bob_revision'),
  '23503', null, 'a note revision cannot have another user''s parent revision'
);
select throws_ok(
  format($q$insert into public.note_revisions (id, user_id, seq, item_id, device_id, body_md)
            values (gen_random_uuid(), %L, 100, %L, %L, 'x')$q$, :'alice', :'alice_item', :'bob_device'),
  '23503', null, 'a note revision cannot name another user''s device'
);
select throws_ok(
  format($q$insert into public.item_links (id, user_id, seq, item_id, related_item_id, relation)
            values (gen_random_uuid(), %L, 100, %L, %L, 'alternative')$q$, :'alice', :'alice_item', :'bob_item'),
  '23503', null, 'an item link cannot point at another user''s item'
);
select throws_ok(
  format($q$insert into public.transcripts (id, user_id, seq, state) values (%L, %L, 100, 'queued')$q$,
         :'bob_bare_item', :'alice'),
  '23503', null, 'a detail row cannot attach to another user''s item'
);
select throws_ok(
  format($q$insert into app_private.jobs (user_id, kind, item_id, input_key, state)
            values (%L, 'archive', %L, 'url', 'queued')$q$, :'alice', :'bob_item'),
  '23503', null, 'a job cannot point at another user''s item'
);
select throws_ok(
  format($q$insert into public.page_blocks (id, user_id, seq, collection_id, kind)
            values (gen_random_uuid(), %L, 100, %L, 'row')$q$, :'alice', :'bob_collection'),
  '23503', null, 'a page block cannot join another user''s collection'
);
select throws_ok(
  format($q$insert into public.collection_places (id, user_id, seq, collection_id, item_id)
            select gen_random_uuid(), %1$L, 100, c.id, %2$L from public.collections c where c.user_id = %1$L$q$,
         :'alice', :'bob_item'),
  '23503', null, 'a place cannot hold another user''s item'
);
select throws_ok(
  format($q$update public.items set stack_id = s.id from public.stacks s where s.user_id = %L and items.id = %L$q$,
         :'bob', :'alice_item'),
  '23503', null, 'an item cannot join another user''s stack'
);

-- ---------------------------------------------------------------------------------------------
-- Check constraints (7)
-- ---------------------------------------------------------------------------------------------

select throws_ok(
  format($q$insert into public.items (id, user_id, seq, type, captured_by) values (gen_random_uuid(), %L, 100, 'pin', 'mac')$q$,
         :'alice'),
  '23514', null, 'items.type rejects a value outside the enumeration'
);
select throws_ok(
  format($q$insert into public.items (id, user_id, seq, type, captured_by) values (gen_random_uuid(), %L, 100, 'image', 'chrome')$q$,
         :'alice'),
  '23514', null, 'items.captured_by rejects a value outside the enumeration'
);
select throws_ok(
  format($q$insert into public.assets (id, user_id, seq, item_id, role, acquisition, mime, bytes, sha256,
            bucket, storage_path, state)
            values (gen_random_uuid(), %1$L, 100, %2$L, 'original', 'page_local', 'image/jpeg', 1, repeat('b', 64),
            'derived', %1$L || '/' || repeat('b', 64), 'pending_upload')$q$, :'alice', :'alice_item'),
  '23514', null, 'an original asset must live in bucket originals'
);
select throws_ok(
  format($q$insert into public.assets (id, user_id, seq, item_id, role, acquisition, mime, bytes, sha256,
            bucket, storage_path, state)
            values (gen_random_uuid(), %1$L, 100, %2$L, 'original', 'page_local', 'image/jpeg', 1, repeat('b', 64),
            'originals', %3$L || '/' || repeat('b', 64), 'pending_upload')$q$, :'alice', :'alice_item', :'bob'),
  '23514', null, 'an asset storage_path must be {user_id}/{sha256}'
);
select throws_ok(
  format($q$insert into public.item_tags (id, user_id, seq, item_id, tag, tag_norm, source, added_at)
            values (gen_random_uuid(), %L, 100, %L, 'x', 'x', 'rule', now())$q$, :'alice', :'alice_item'),
  '23514', null, 'a rule tag needs its rule_id'
);
select throws_ok(
  format($q$update public.user_settings set id = %L where user_id = %L$q$, :'bob', :'alice'),
  '23514', null, 'user_settings.id must equal user_id'
);
select throws_ok(
  format($q$insert into public.reminder_deliveries (id, user_id, seq, reminder_id, occurrence_rev, device_id, channel, state)
            select gen_random_uuid(), user_id, 100, reminder_id, occurrence_rev, device_id, channel, 'accepted'
            from public.reminder_deliveries where user_id = %L$q$, :'alice'),
  '23505', null, 'one delivery per reminder, occurrence, device and channel'
);

-- ---------------------------------------------------------------------------------------------
-- Generated search column (1)
-- ---------------------------------------------------------------------------------------------

select ok(
  (select search @@ to_tsquery('simple', 'walnut & example.com') from public.items where id = :'alice_item'),
  'items.search covers the title and the source domain'
);

-- ---------------------------------------------------------------------------------------------
-- Storage policies (11)
-- ---------------------------------------------------------------------------------------------

select results_eq(
  $$select id, public from storage.buckets where id in ('originals', 'derived') order by id$$,
  $$values ('derived'::text, false), ('originals'::text, false)$$,
  'buckets originals and derived exist and are private'
);

insert into storage.buckets (id, name, public) values ('schema-rls-other', 'schema-rls-other', false);
insert into storage.objects (bucket_id, name) values ('originals', :'bob' || '/' || repeat('c', 64));

select tests.act_as(:'alice'::uuid);

select throws_ok(
  format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'originals', :'bob' || '/' || repeat('d', 64)),
  '42501', null, 'a user cannot upload under another user''s prefix'
);
select throws_ok(
  format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'originals', repeat('d', 64)),
  '42501', null, 'a user cannot upload outside a user prefix'
);
select throws_ok(
  format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'schema-rls-other', :'alice' || '/' || repeat('d', 64)),
  '42501', null, 'the policies cover buckets originals and derived only'
);
select lives_ok(
  format('insert into storage.objects (bucket_id, name) values (%L, %L), (%L, %L)',
         'originals', :'alice' || '/' || repeat('e', 64), 'derived', :'alice' || '/' || repeat('e', 64)),
  'a user can upload under their own prefix in originals and derived'
);
select results_eq(
  $$select bucket_id, name from storage.objects where bucket_id in ('originals', 'derived') order by bucket_id$$,
  format('values (%L, %L), (%L, %L)',
         'derived', :'alice' || '/' || repeat('e', 64), 'originals', :'alice' || '/' || repeat('e', 64)),
  'a user lists only their own objects'
);
select is_empty(
  format('update storage.objects set metadata = %L where name like %L returning id', '{}', :'alice' || '/%'),
  'a user cannot update objects, even their own'
);
select set_config('storage.allow_delete_query', 'true', true) as allow_delete \gset
select is_empty(
  format('delete from storage.objects where name like %L returning id', :'alice' || '/%'),
  'a user cannot delete objects, even their own'
);

select tests.act_as(:'bob'::uuid);
select is_empty(
  format('select 1 from storage.objects where name like %L', :'alice' || '/%'),
  'another user cannot read the objects'
);

select tests.act_as_anon();
select throws_ok(
  format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'originals', :'alice' || '/' || repeat('f', 64)),
  '42501', null, 'anon cannot upload'
);
select is_empty(
  $$select 1 from storage.objects where bucket_id in ('originals', 'derived')$$,
  'anon reads no objects'
);

-- ---------------------------------------------------------------------------------------------
-- Queues (2)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select results_eq(
  'select queue_name::text from pgmq.list_queues() order by 1',
  array['archive', 'maintenance', 'polish', 'title', 'transcribe'],
  'pgmq queues polish, archive, transcribe, maintenance and title exist'
);
select ok(
  not has_schema_privilege('anon', 'pgmq', 'USAGE') and not has_schema_privilege('authenticated', 'pgmq', 'USAGE'),
  'anon and authenticated cannot use schema pgmq'
);

-- ---------------------------------------------------------------------------------------------
-- Realtime: broadcasts on 'user:<uid>' reach that user only (4)
-- ---------------------------------------------------------------------------------------------

insert into realtime.messages (topic, extension, event, payload, private)
values ('user:' || :'alice', 'broadcast', 'changes', '{"seq": 1}', true),
       ('user:' || :'bob', 'broadcast', 'changes', '{"seq": 1}', true);

select tests.act_as(:'alice'::uuid);
select set_config('realtime.topic', 'user:' || :'alice', true) as topic \gset
select is(
  (select count(*)::int from realtime.messages where topic = 'user:' || :'alice'), 1,
  'a user receives broadcasts on their own topic'
);
select set_config('realtime.topic', 'user:' || :'bob', true) as topic \gset
select is(
  (select count(*)::int from realtime.messages where topic = 'user:' || :'bob'), 0,
  'a user cannot join another user''s topic'
);
select tests.act_as(:'bob'::uuid);
select set_config('realtime.topic', 'user:' || :'alice', true) as topic \gset
select is(
  (select count(*)::int from realtime.messages), 0,
  'another user sees nothing on the topic'
);
select tests.act_as_anon();
select set_config('realtime.topic', 'user:' || :'alice', true) as topic \gset
select is(
  (select count(*)::int from realtime.messages), 0,
  'anon receives no broadcasts'
);

-- ---------------------------------------------------------------------------------------------
-- app_private helpers (14)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();

select app_private.uuid_v7() as v7_first \gset
select pg_sleep(0.005);
select app_private.uuid_v7() as v7_second \gset
select ok(
  substr(:'v7_first', 15, 1) = '7' and substr(:'v7_first', 20, 1) in ('8', '9', 'a', 'b'),
  'uuid_v7 sets version 7 and the RFC 4122 variant'
);
select ok(:'v7_first'::uuid < :'v7_second'::uuid, 'uuid_v7 values sort in creation order');
select ok(
  abs(('x' || lpad(replace(left(:'v7_second', 13), '-', ''), 16, '0'))::bit(64)::bigint
      - floor(extract(epoch from clock_timestamp()) * 1000)::bigint) < 5000,
  'uuid_v7 starts with the current Unix time in milliseconds'
);
select is(
  app_private.uuid_v5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'python.org'),
  '886313e1-3b8a-5372-9b90-0c9aee199e5d'::uuid,
  'uuid_v5 matches the RFC 4122 test vector'
);

select is(
  app_private.hlc_make(1759424400000, 7, 'server'), '001759424400000:00007:server',
  'hlc_make pads ms to 15 digits and the counter to 5'
);
select throws_ok(
  $$select app_private.hlc_make(1, 100000, 'server')$$, '22003', null,
  'hlc_make rejects a counter with more than 5 digits'
);
select ok(
  app_private.hlc_valid('001759424400000:00000:0192f0c1-0000-7000-8000-000000000001')
  and app_private.hlc_valid('001759424400000:00000:server'),
  'hlc_valid accepts a device id or server'
);
select ok(
  not app_private.hlc_valid('1759424400000:0:server') and not app_private.hlc_valid(null)
  and not app_private.hlc_valid('001759424400000:00000:'),
  'hlc_valid rejects unpadded, empty and null values'
);
select is(app_private.hlc_ms('001759424400000:00003:server'), 1759424400000::bigint, 'hlc_ms reads the ms part');
select is(
  array[
    app_private.hlc_cmp('001759424400001:00000:a', '001759424400000:99999:z'),
    app_private.hlc_cmp('001759424400000:00002:a', '001759424400000:00001:z'),
    app_private.hlc_cmp('001759424400000:00001:b', '001759424400000:00001:a'),
    app_private.hlc_cmp('001759424400000:00001:a', '001759424400000:00001:a')],
  array[1, 1, 1, 0],
  'hlc_cmp orders by ms, then counter, then device id'
);
select is(
  app_private.hlc_cmp('001759424400000:00001:B', '001759424400000:00001:a'), -1,
  'hlc_cmp compares bytewise (collation C)'
);
select is(
  array[app_private.hlc_cmp(null, '001759424400000:00000:a'), app_private.hlc_cmp(null, null)],
  array[-1, 0], 'hlc_cmp sorts null lowest'
);
select ok(
  app_private.hlc_newer('001759424400000:00001:a', null)
  and not app_private.hlc_newer('001759424400000:00001:a', '001759424400000:00001:a'),
  'hlc_newer: a version beats null; an equal version does not win'
);
select is(
  app_private.hlc_max('001759424400000:00001:a', '001759424400000:00002:a'), '001759424400000:00002:a',
  'hlc_max returns the newer version'
);

-- ---------------------------------------------------------------------------------------------
-- Deleting an Auth user removes their rows (2)
-- ---------------------------------------------------------------------------------------------

select lives_ok(format('delete from auth.users where id = %L', :'bob'), 'an Auth user with rows in every table can be deleted');
select is_empty(
  (select string_agg(format('select 1 from public.%I where user_id = %L', t, :'bob'), ' union all ')
   from unnest(:'public_tables'::text[]) t),
  'deleting the Auth user removes their rows from every public table'
);

select * from finish();
rollback;
