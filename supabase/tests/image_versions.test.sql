-- pgtap:image_versions (WP-10.63, ADR-0021 §1, docs/dev-plan/02 "assets", "items"): an item keeps versions of its
-- picture. Roles cutout and effect live in bucket derived; acquisition edit is a browser-baked image. The create-only
-- columns source_asset_id, label and edit_params have a shape (cutout and effect carry a source and edit_params,
-- only they carry a label, polished may carry a source) and the source must be a live asset of the same item.
-- Clients may delete an effect, no other role, and not while the item shows it. items.shown_asset_id is
-- last-writer-wins and must name a live, uploaded image of the same item with a version role; a stale write is
-- dropped, not refused; null is always accepted; writing it never touches the polish job; a purge nulls it.
begin;
select plan(47);

select tests.create_user('iv_a') as a \gset
select tests.create_user('iv_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as p, gen_random_uuid() as cover, gen_random_uuid() as img, gen_random_uuid() as img_orig,
       gen_random_uuid() as e1, gen_random_uuid() as e2, gen_random_uuid() as e3, gen_random_uuid() as thumb,
       gen_random_uuid() as vid, gen_random_uuid() as item_b, gen_random_uuid() as orig_b, gen_random_uuid() as bad \gset

create function pg_temp.sha(p_text text) returns text
language sql
as $$ select encode(sha256(convert_to(p_text, 'UTF8')), 'hex') $$;
-- An asset change for the signed-in user: role, bucket and mime as given, plus p_extra.
create function pg_temp.asset(p_dev uuid, p_id uuid, p_item uuid, p_role text, p_tag text, p_bucket text,
  p_extra jsonb default '{}', p_mime text default 'image/png', p_n int default 1)
returns jsonb
language sql
as $$
  select tests.change('assets', p_id, jsonb_build_object('item_id', p_item, 'role', p_role,
    'acquisition', case when p_role in ('effect', 'cutout') then 'edit' else 'page_local' end, 'mime', p_mime,
    'bytes', 10, 'sha256', pg_temp.sha(p_tag), 'bucket', p_bucket,
    'storage_path', (select auth.uid())::text || '/' || pg_temp.sha(p_tag), 'state', 'pending_upload',
    'origin_device_id', p_dev) || p_extra, tests.hlc(p_n, p_dev))
$$;
-- Puts the asset's object in Storage and marks it uploaded, as the signed-in user.
create function pg_temp.upload(p_asset uuid) returns jsonb
language plpgsql
as $$
declare
  v_uid uuid := (select auth.uid());
  v_bucket text;
  v_path text;
begin
  perform tests.act_as_postgres();
  select bucket, storage_path into v_bucket, v_path from public.assets where id = p_asset;
  insert into storage.objects (bucket_id, name, metadata) values (v_bucket, v_path, '{"size": 10}');
  perform tests.act_as(v_uid);
  return public.asset_mark_uploaded(jsonb_build_object('protocol_version', 2, 'asset_id', p_asset));
end;
$$;
create function pg_temp.shown(p_dev uuid, p_item uuid, p_asset uuid, p_n int) returns jsonb
language sql
as $$
  select tests.push1(p_dev, tests.change('items', p_item, jsonb_build_object('shown_asset_id', p_asset),
    tests.hlc(p_n, p_dev)))
$$;
grant execute on function pg_temp.sha(text), pg_temp.asset(uuid, uuid, uuid, text, text, text, jsonb, text, int),
  pg_temp.upload(uuid), pg_temp.shown(uuid, uuid, uuid, int) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Catalog (3)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select ok(app_private.entity_spec('assets') -> 'create' @> '["source_asset_id", "label", "edit_params"]'
  and app_private.entity_spec('assets') -> 'refs' @> '{"source_asset_id": "assets", "item_id": "items"}'
  and app_private.entity_spec('assets') -> 'write' = '[]'::jsonb,
  'clients create source_asset_id, label and edit_params, and write no asset field later');
select ok(app_private.entity_spec('items') -> 'write' @> '["shown_asset_id", "cover_asset_id"]'
  and app_private.entity_spec('items') -> 'refs' @> '{"shown_asset_id": "assets", "cover_asset_id": "assets"}',
  'clients write items.shown_asset_id, a reference to an asset');
select is(
  (select coalesce(array_agg(m[1] order by m[1]), '{}') from regexp_matches(
     (select pg_get_constraintdef(oid) from pg_constraint where conname = 'change_log_entity_check'),
     '''([a-z_]+)''', 'g') m
   where m[1] not in ('items', 'assets')
     and app_private.entity_spec(m[1]) is distinct from app_private.entity_spec_0041(m[1])),
  '{}'::text[], 'every other entity is unchanged');

-- ---------------------------------------------------------------------------------------------
-- Setup: A has a product with an uploaded cover (its polish job is queued) and an image item; B has an image.
-- ---------------------------------------------------------------------------------------------

select tests.act_as('iv_b');
select tests.register_device(:'dev_b', 'web') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', :'item_b', '{"type": "image", "captured_by": "extension"}', tests.hlc(1, :'dev_b')),
  pg_temp.asset(:'dev_b', :'orig_b', :'item_b', 'original', 'iv-orig-b', 'originals', '{}', 'image/jpeg'))) as ignored \gset
select pg_temp.upload(:'orig_b') as ignored \gset

select tests.act_as('iv_a');
select tests.register_device(:'dev_a', 'web') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'p', '{"type": "product", "captured_by": "extension", "title": "Lamp"}', tests.hlc(1, :'dev_a')),
  pg_temp.asset(:'dev_a', :'cover', :'p', 'original', 'iv-cover', 'originals', '{}', 'image/jpeg'),
  tests.change('product_details', :'p', '{"price": 40}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'p', jsonb_build_object('cover_asset_id', :'cover'), tests.hlc(2, :'dev_a')),
  tests.change('items', :'img', '{"type": "image", "captured_by": "extension"}', tests.hlc(1, :'dev_a')),
  pg_temp.asset(:'dev_a', :'img_orig', :'img', 'original', 'iv-img', 'originals', '{}', 'image/jpeg'))) as ignored \gset
select pg_temp.upload(:'cover') as ignored \gset
select pg_temp.upload(:'img_orig') as ignored \gset
select tests.act_as_postgres();
select id as job_p, input_key as key_p, state as state_p from app_private.jobs where item_id = :'p' and kind = 'polish' \gset
select is(:'state_p'::text, 'queued', 'the product''s polish job is queued');
select seq as details_seq from public.product_details where id = :'p' \gset

-- ---------------------------------------------------------------------------------------------
-- Versions: roles, shape and provenance (14)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('iv_a');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', :'e1', :'p', 'effect', 'iv-e1', 'derived',
  jsonb_build_object('source_asset_id', :'cover', 'label', 'Poster',
    'edit_params', '{"effect": "riso", "preset": "duo", "params": {"inks": 2}, "v": 1}'::jsonb))) ->> 'status',
  'applied', 'an effect of the cover is applied (derived, acquisition edit, a source, edit_params, a label)');
select tests.act_as_postgres();
select results_eq(format('select role, acquisition, bucket, source_asset_id, label, edit_params ->> ''effect''
    from public.assets where id = %L', :'e1'),
  format('values (%L::text, %L::text, %L::text, %L::uuid, %L::text, %L::text)', 'effect', 'edit', 'derived', :'cover',
    'Poster', 'riso'),
  'it is stored with its provenance');
select tests.act_as('iv_a');
select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pall \gset
select is(
  (select c -> 'row' -> 'edit_params' ->> 'preset' || ':' || (c -> 'row' ->> 'source_asset_id')
   from jsonb_array_elements(:'pall'::jsonb -> 'changes') c where c ->> 'id' = :'e1'),
  'duo:' || :'cover', 'a pull carries the version''s source and edit_params');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'effect', 'iv-x1', 'originals',
  jsonb_build_object('source_asset_id', :'cover', 'edit_params', '{"effect": "dither"}'::jsonb))) ->> 'status',
  'invalid', 'an effect is refused in bucket originals');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'cutout', 'iv-x2', 'originals',
  jsonb_build_object('source_asset_id', :'cover', 'edit_params', '{"run": 0}'::jsonb))) ->> 'status',
  'invalid', 'and so is a cut-out');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'effect', 'iv-x3', 'derived',
  jsonb_build_object('source_asset_id', :'cover'))) ->> 'status', 'invalid', 'an effect needs edit_params');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'effect', 'iv-x4', 'derived',
  '{"edit_params": {"effect": "dither"}}')) ->> 'status', 'invalid', 'and a source');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'effect', 'iv-x5', 'derived',
  jsonb_build_object('source_asset_id', :'cover', 'edit_params', '["dither"]'::jsonb))) ->> 'status', 'invalid',
  'edit_params must be an object');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'effect', 'iv-x6', 'derived',
  jsonb_build_object('source_asset_id', :'cover', 'edit_params', '{"effect": "dither"}'::jsonb,
    'label', repeat('x', 81)))) ->> 'status', 'invalid', 'a label has at most 80 characters');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'original', 'iv-x7', 'originals',
  '{"label": "Mine", "edit_params": {"effect": "dither"}}', 'image/jpeg')) ->> 'status', 'invalid',
  'an original carries no label or edit_params');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'thumbnail', 'iv-x8', 'derived',
  jsonb_build_object('source_asset_id', :'cover'))) ->> 'status', 'invalid', 'a thumbnail carries no source');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'effect', 'iv-x9', 'derived',
  jsonb_build_object('source_asset_id', :'img_orig', 'edit_params', '{"effect": "dither"}'::jsonb))) -> 'field',
  '"source_asset_id"', 'a source of another item is refused');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), :'p', 'effect', 'iv-x10', 'derived',
  jsonb_build_object('source_asset_id', :'orig_b', 'edit_params', '{"effect": "dither"}'::jsonb))) ->> 'status',
  'forbidden_reference', 'and another user''s asset');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', :'bad', :'p', 'effect', 'iv-x11', 'derived',
  jsonb_build_object('source_asset_id', :'bad', 'edit_params', '{"effect": "dither"}'::jsonb))) ->> 'status',
  'forbidden_reference', 'and the asset itself');

-- ---------------------------------------------------------------------------------------------
-- Create-only (3)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev_a', tests.change('assets', :'e1', '{"label": "Renamed"}', tests.hlc(5, :'dev_a')))
  ->> 'field', 'label', 'a later label write is refused (create-only)');
select is(tests.push1(:'dev_a', tests.change('assets', :'e1', '{"edit_params": {"effect": "ascii"}}',
  tests.hlc(5, :'dev_a'))) ->> 'field', 'edit_params', 'and so is a later edit_params write');
select seq as e1_seq from public.assets where id = :'e1' \gset
select tests.push1(:'dev_a', pg_temp.asset(:'dev_a', :'e1', :'p', 'effect', 'iv-e1', 'derived',
  jsonb_build_object('source_asset_id', :'cover', 'label', 'Poster',
    'edit_params', '{"effect": "riso", "preset": "duo", "params": {"inks": 2}, "v": 1}'::jsonb))) ->> 'status'
  as replay \gset
select ok(:'replay' = 'applied' and (select seq from public.assets where id = :'e1') = :'e1_seq'::bigint,
  'a replayed create is applied and changes nothing');

-- ---------------------------------------------------------------------------------------------
-- shown_asset_id (13)
-- ---------------------------------------------------------------------------------------------

select is(pg_temp.shown(:'dev_a', :'p', :'e1', 10) -> 'field', '"shown_asset_id"',
  'a version still uploading cannot be shown');
select pg_temp.upload(:'e1') ->> 'status' as up_e1 \gset
select is(:'up_e1'::text, 'applied', 'the effect is uploaded');
select is(pg_temp.shown(:'dev_a', :'p', :'e1', 11) ->> 'status', 'applied', 'then the item shows it');
select tests.act_as_postgres();
select is((select shown_asset_id from public.items where id = :'p'), :'e1'::uuid, 'shown_asset_id names it');
select tests.act_as('iv_a');
select is(pg_temp.shown(:'dev_a', :'p', :'img_orig', 12) -> 'field', '"shown_asset_id"',
  'an image of another item is refused');
select is(pg_temp.shown(:'dev_a', :'p', :'orig_b', 12) ->> 'status', 'forbidden_reference',
  'another user''s image is refused');
select is(pg_temp.shown(:'dev_a', :'p', gen_random_uuid(), 12) ->> 'status', 'forbidden_reference',
  'an asset that does not exist is refused');
select tests.push(:'dev_a', jsonb_build_array(
  pg_temp.asset(:'dev_a', :'thumb', :'p', 'thumbnail', 'iv-thumb', 'derived', '{}', 'image/webp'),
  pg_temp.asset(:'dev_a', :'vid', :'p', 'original', 'iv-vid', 'originals', '{}', 'video/mp4'))) as ignored \gset
select pg_temp.upload(:'thumb') as ignored \gset
select pg_temp.upload(:'vid') as ignored \gset
select is(pg_temp.shown(:'dev_a', :'p', :'thumb', 12) -> 'field', '"shown_asset_id"', 'a thumbnail is never shown');
select is(pg_temp.shown(:'dev_a', :'p', :'vid', 12) -> 'field', '"shown_asset_id"', 'nor a file that is not an image');
select tests.act_as_postgres();
select is((select shown_asset_id from public.items where id = :'p'), :'e1'::uuid, 'refused writes left it alone');
select tests.act_as('iv_a');
select is(pg_temp.shown(:'dev_a', :'p', :'cover', 13) ->> 'status', 'applied', 'the cover can be shown ("Use original")');
select is(pg_temp.shown(:'dev_a', :'p', null, 14) ->> 'status', 'applied', 'null is always accepted (the default rule)');
select is(pg_temp.shown(:'dev_a', :'p', :'e1', 15) ->> 'status', 'applied', 'and the effect can be shown again');

-- ---------------------------------------------------------------------------------------------
-- Deleting versions (6)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev_a', tests.change('assets', :'cover', null, tests.hlc(20, :'dev_a'), 'delete')) ->> 'detail',
  'op delete is not supported for assets', 'a cover cannot be deleted');
select is(tests.push1(:'dev_a', tests.change('assets', :'e1', null, tests.hlc(20, :'dev_a'), 'delete')) ->> 'field',
  'id', 'the shown version cannot be deleted');
select tests.push(:'dev_a', jsonb_build_array(pg_temp.asset(:'dev_a', :'e2', :'p', 'effect', 'iv-e2', 'derived',
  jsonb_build_object('source_asset_id', :'e1', 'edit_params', '{"effect": "halftone"}'::jsonb)))) as ignored \gset
select is(tests.push1(:'dev_a', tests.change('assets', :'e2', null, tests.hlc(21, :'dev_a'), 'delete')) ->> 'status',
  'applied', 'another effect (made from the first) is deleted');
select tests.act_as_postgres();
select ok((select deleted_at is not null from public.assets where id = :'e2')
  and (select deleted_at is null from public.assets where id = :'e1'), 'it is in the tombstones; the shown one is not');
select tests.act_as('iv_a');
select is(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', :'e3', :'p', 'effect', 'iv-e3', 'derived',
  jsonb_build_object('source_asset_id', :'e2', 'edit_params', '{"effect": "crt"}'::jsonb))) -> 'field',
  '"source_asset_id"', 'a deleted version is no source');
select is(pg_temp.shown(:'dev_a', :'p', :'e2', 22) -> 'field', '"shown_asset_id"', 'and cannot be shown');

-- ---------------------------------------------------------------------------------------------
-- Stale writes, polish jobs and purge (5)
-- ---------------------------------------------------------------------------------------------

select pg_temp.shown(:'dev_a', :'p', :'e2', 3) ->> 'status' as stale \gset
select ok(:'stale' = 'applied' and (select shown_asset_id from public.items where id = :'p') = :'e1'::uuid,
  'a stale write naming a deleted version loses last-writer-wins instead of being refused');
select tests.act_as_postgres();
select results_eq(
  format('select id, input_key, state from app_private.jobs where item_id = %L and kind = ''polish''', :'p'),
  format('values (%L::uuid, %L::text, %L::text)', :'job_p', :'key_p', 'queued'),
  'showing versions left the polish job alone: one job, the same input, still queued');
select is((select seq from public.product_details where id = :'p'), :'details_seq'::bigint,
  'and product_details (polish_state) unchanged');
select tests.act_as('iv_a');
select is(tests.push1(:'dev_a', tests.change('items', :'p', null, tests.hlc(30, :'dev_a'), 'purge')) ->> 'status',
  'applied', 'the product is purged');
select tests.act_as_postgres();
select is((select shown_asset_id from public.items where id = :'p'), null, 'the purge nulls shown_asset_id');

-- 0046: no asset of a purged item is left to delete; a bad item_id gets 0032's answer (2)
select tests.act_as('iv_a');
select is(tests.push1(:'dev_a', tests.change('assets', :'cover', null, tests.hlc(40, :'dev_a'), 'delete')) ->> 'detail',
  'row not found', 'a purged item''s assets are gone with it: no asset outlives its item to be deleted');
select isnt(tests.push1(:'dev_a', pg_temp.asset(:'dev_a', gen_random_uuid(), gen_random_uuid(), 'effect', 'iv-x12',
  'derived', jsonb_build_object('source_asset_id', :'img_orig', 'edit_params', '{"effect": "dither"}'::jsonb)))
  ->> 'field', 'source_asset_id', 'an effect of no item is answered about its item, not its source');
select tests.act_as_postgres();

select * from finish();
rollback;
