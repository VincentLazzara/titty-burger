-- pgtap:video_assets (WP-10.60, ADR-0020, docs/dev-plan/02 §12): a stored video is a video item with an original
-- (the file, bucket originals, a video/* mime) and a thumbnail (its poster, bucket derived) that is the item's
-- cover. sync_push accepts both, with no upper bound on bytes; asset_mark_uploaded checks the object's size and
-- flips the original to uploaded; each role is refused in the other bucket; a pull carries the file's type.
begin;
select plan(12);

select tests.create_user('va_a') as a \gset
select gen_random_uuid() as dev, gen_random_uuid() as vid, gen_random_uuid() as orig, gen_random_uuid() as thumb,
       gen_random_uuid() as dropped, gen_random_uuid() as dorig \gset
select encode(sha256('va-orig'::bytea), 'hex') as sha_orig, encode(sha256('va-thumb'::bytea), 'hex') as sha_thumb,
       encode(sha256('va-dorig'::bytea), 'hex') as sha_dorig \gset

-- 150 MiB: over the old 50 MiB storage limit, under the 200 MiB client cap.
create function pg_temp.asset(p_dev uuid, p_id uuid, p_item uuid, p_role text, p_sha text, p_bucket text,
  p_mime text, p_bytes bigint default 157286400)
returns jsonb
language sql
as $$
  select tests.change('assets', p_id, jsonb_build_object('item_id', p_item, 'role', p_role,
    'acquisition', 'page_local', 'mime', p_mime, 'width', 1280, 'height', 720, 'bytes', p_bytes, 'sha256', p_sha,
    'bucket', p_bucket, 'storage_path', (select auth.uid())::text || '/' || p_sha, 'state', 'pending_upload',
    'origin_device_id', p_dev), tests.hlc(1, p_dev))
$$;
grant execute on function pg_temp.asset(uuid, uuid, uuid, text, text, text, text, bigint) to authenticated;

create function pg_temp.mark(p_asset uuid) returns jsonb
language sql
as $$
  select public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', p_asset))
$$;
grant execute on function pg_temp.mark(uuid) to authenticated;

select tests.act_as('va_a');
select tests.register_device(:'dev', 'web') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- A stored video: the item, its file, its poster and the cover in one push (4)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev', jsonb_build_array(
  tests.change('items', :'vid', '{"type": "video", "captured_by": "extension", "source_url": "https://clips.example/v",
    "title": "Clip", "source_kind": "video", "source_kind_by": "page", "source_facts": {"duration": 12.345}}',
    tests.hlc(1, :'dev')),
  pg_temp.asset(:'dev', :'orig', :'vid', 'original', :'sha_orig', 'originals', 'video/mp4'),
  pg_temp.asset(:'dev', :'thumb', :'vid', 'thumbnail', :'sha_thumb', 'derived', 'image/jpeg', 20480),
  tests.change('items', :'vid', jsonb_build_object('cover_asset_id', :'thumb'), tests.hlc(2, :'dev')))) as r \gset
select is(
  array(select a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a),
  array['applied', 'applied', 'applied', 'applied'], 'a video item, its original, its thumbnail and the cover apply');
select is(
  array(select role || ':' || bucket || ':' || mime || ':' || bytes from public.assets where item_id = :'vid'
        order by role),
  array['original:originals:video/mp4:157286400', 'thumbnail:derived:image/jpeg:20480'],
  'the file is in originals with its video type and size; the poster is in derived');
select results_eq(format('select cover_asset_id, (source_facts ->> ''duration'')::numeric from public.items where id = %L',
    :'vid'),
  format('values (%L::uuid, 12.345::numeric)', :'thumb'), 'the cover is the poster, and the duration is a source fact');
select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pall \gset
select is(
  (select c -> 'row' ->> 'mime' from jsonb_array_elements(:'pall'::jsonb -> 'changes') c where c ->> 'id' = :'orig'),
  'video/mp4', 'a pull carries the original with its video type');

-- ---------------------------------------------------------------------------------------------
-- asset_mark_uploaded (4)
-- ---------------------------------------------------------------------------------------------

select is(pg_temp.mark(:'orig') ->> 'status', 'object_missing', 'marking before the upload reports object_missing');
select tests.act_as_postgres();
insert into storage.objects (bucket_id, name, metadata)
values ('originals', :'a' || '/' || :'sha_orig', '{"size": 1000}');
select tests.act_as('va_a');
select is(pg_temp.mark(:'orig') ->> 'status', 'size_mismatch', 'a short object is a size mismatch');
select tests.act_as_postgres();
update storage.objects set metadata = '{"size": 157286400}' where bucket_id = 'originals'
  and name = :'a' || '/' || :'sha_orig';
select tests.act_as('va_a');
select is(pg_temp.mark(:'orig') ->> 'status', 'applied', 'the full object marks the original uploaded');
select is((select state from public.assets where id = :'orig'), 'uploaded', 'the original is uploaded');

-- ---------------------------------------------------------------------------------------------
-- Wrong buckets are refused (2)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev', pg_temp.asset(:'dev', gen_random_uuid(), :'vid', 'original',
  encode(sha256('va-orig-2'::bytea), 'hex'), 'derived', 'video/webm')) ->> 'status', 'invalid',
  'a video original is refused in bucket derived');
select is(tests.push1(:'dev', pg_temp.asset(:'dev', gen_random_uuid(), :'vid', 'thumbnail',
  encode(sha256('va-thumb-2'::bytea), 'hex'), 'originals', 'image/jpeg', 2048)) ->> 'status', 'invalid',
  'a video poster is refused in bucket originals');

-- ---------------------------------------------------------------------------------------------
-- A file dropped into the web library: no source URL (2)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev', jsonb_build_array(
  tests.change('items', :'dropped', '{"type": "video", "captured_by": "web", "title": "holiday.webm"}',
    tests.hlc(3, :'dev')),
  pg_temp.asset(:'dev', :'dorig', :'dropped', 'original', :'sha_dorig', 'originals', 'video/webm', 4096))) as r2 \gset
select is(
  array(select a ->> 'status' from jsonb_array_elements(:'r2'::jsonb -> 'acks') a),
  array['applied', 'applied'], 'a video with no source URL and its original apply');
select is((select source_url from public.items where id = :'dropped'), null, 'the dropped video has no source URL');

select * from finish();
rollback;
