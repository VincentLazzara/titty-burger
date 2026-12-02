-- pgtap:collection_media (WP-10.35, spec LIB-14, LIB-18, ADR-0018 §7): a collection page's uploaded cover is a
-- collection_media row written through apply_change; its file fields are create-only and state is last-writer-wins;
-- bad mimes, sizes, hashes, buckets and paths are refused; another user's collection is refused; media_mark_uploaded
-- checks the object; it is pulled after page_blocks; storage_gc_candidates keeps an object a live or recently deleted
-- row names and collects a 31-day-deleted row's object unless an asset names it; storage_gc_done re-arms an uploaded
-- row that lost its object; RLS shows each user only their own rows; the account purge empties the table.
-- Other users' old objects are dated now inside this rolled-back transaction, as in storage_gc.test.sql.
begin;
select plan(30);

select tests.create_user('cm_a') as a \gset
select tests.create_user('cm_b') as b \gset
select gen_random_uuid() as dev, gen_random_uuid() as dev_b, gen_random_uuid() as apt, gen_random_uuid() as col_b,
       gen_random_uuid() as m1, gen_random_uuid() as m2, gen_random_uuid() as m_old, gen_random_uuid() as m_shared,
       gen_random_uuid() as m_bad, gen_random_uuid() as m_b, gen_random_uuid() as item, gen_random_uuid() as asset \gset
select encode(sha256('cm-cover'::bytea), 'hex') as sha1, encode(sha256('cm-next'::bytea), 'hex') as sha2,
       encode(sha256('cm-old'::bytea), 'hex') as sha_old, encode(sha256('cm-shared'::bytea), 'hex') as sha_s \gset

create function pg_temp.media(p_col uuid, p_sha text, p_uid uuid) returns jsonb
language sql
as $$
  select jsonb_build_object('collection_id', p_col, 'role', 'cover', 'mime', 'image/jpeg', 'width', 1600,
    'height', 900, 'bytes', 10, 'sha256', p_sha, 'bucket', 'originals', 'storage_path', p_uid || '/' || p_sha,
    'state', 'pending_upload')
$$;
create function pg_temp.put_object(p_path text, p_age interval) returns void
language sql
as $$
  insert into storage.objects (bucket_id, name, metadata, created_at)
  values ('originals', p_path, '{"size": 10}', now() - p_age)
$$;
create function pg_temp.hide_others(p_uid uuid) returns void
language sql
security definer
as $$
  with o as (
    select o.id from storage.objects o
    where o.bucket_id in ('originals', 'derived') and o.created_at < now() - interval '24 hours'
      and o.name not like p_uid || '/%'
    order by o.bucket_id, o.name
    for update)
  update storage.objects s set created_at = now() from o where s.id = o.id
$$;
create function pg_temp.candidates(p_uid uuid) returns text[]
language plpgsql
as $$
begin
  perform pg_temp.hide_others(p_uid);
  return (select coalesce(array_agg(o ->> 'path' order by o ->> 'path'), '{}')
          from jsonb_array_elements(public.storage_gc_candidates('{}') -> 'objects') o
          where o ->> 'path' like p_uid || '/%');
end;
$$;
grant execute on function pg_temp.media(uuid, text, uuid) to authenticated;
grant execute on function pg_temp.candidates(uuid) to service_role;
grant execute on function pg_temp.hide_others(uuid) to service_role;

select tests.act_as('cm_b');
select tests.register_device(:'dev_b', 'web') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('collections', :'col_b', '{"name": "B''s room", "sort_key": "V"}', tests.hlc(1, :'dev_b')),
  tests.change('collection_media', :'m_b', pg_temp.media(:'col_b', :'sha1', :'b'), tests.hlc(1, :'dev_b'))))
  as ignored \gset

select tests.act_as('cm_a');
select tests.register_device(:'dev', 'web') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Create and write (12)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev', jsonb_build_array(
  tests.change('collections', :'apt', '{"name": "Apartment", "sort_key": "V"}', tests.hlc(1, :'dev')),
  tests.change('collection_media', :'m1', pg_temp.media(:'apt', :'sha1', :'a'), tests.hlc(1, :'dev')))) as r \gset
select is(
  (select count(*) from jsonb_array_elements(:'r'::jsonb -> 'acks') a where a ->> 'status' <> 'applied'),
  0::bigint, 'a collection and its cover media are applied');
select is((select array[role, state, storage_path] from public.collection_media where id = :'m1'),
  array['cover', 'pending_upload', :'a' || '/' || :'sha1'], 'the row is stored pending_upload');
select is(tests.push1(:'dev', tests.change('collection_media', :'m1', '{"state": "failed"}', tests.hlc(2, :'dev')))
  ->> 'status', 'applied', 'state is writable');
-- uploaded is server-maintained, as for assets: only media_mark_uploaded writes it.
select is(tests.push1(:'dev', tests.change('collection_media', :'m1', '{"state": "uploaded"}', tests.hlc(2, :'dev')))
  ->> 'status', 'forbidden_field', 'a client cannot write uploaded');
select is(tests.push1(:'dev', tests.change('collection_media', :'m_bad',
  pg_temp.media(:'apt', :'sha2', :'a') || '{"state": "uploaded"}', tests.hlc(2, :'dev'))) ->> 'status',
  'forbidden_field', 'a client cannot create a row uploaded, without its object');
select is(tests.push1(:'dev', tests.change('collection_media', :'m1', jsonb_build_object('sha256', :'sha2'),
  tests.hlc(3, :'dev'))) ->> 'status', 'forbidden_field', 'sha256 is create-only');
select is(tests.push1(:'dev', tests.change('collection_media', :'m1', '{"collection_id": null}', tests.hlc(3, :'dev')))
  ->> 'status', 'forbidden_field', 'collection_id is create-only');
select is(tests.push1(:'dev', tests.change('collection_media', :'m_bad',
  pg_temp.media(:'apt', :'sha2', :'a') || '{"mime": "image/svg+xml"}', tests.hlc(4, :'dev'))) ->> 'status',
  'invalid', 'a mime that is not a raster image is refused');
select is(tests.push1(:'dev', tests.change('collection_media', :'m_bad',
  pg_temp.media(:'apt', :'sha2', :'a') || '{"bytes": 52428801}', tests.hlc(4, :'dev'))) ->> 'status',
  'invalid', 'more than 50 MiB is refused');
select is(tests.push1(:'dev', tests.change('collection_media', :'m_bad',
  pg_temp.media(:'apt', :'sha2', :'a') || '{"bucket": "derived"}', tests.hlc(4, :'dev'))) ->> 'status',
  'invalid', 'a bucket other than originals is refused');
select is(tests.push1(:'dev', tests.change('collection_media', :'m_bad',
  pg_temp.media(:'apt', :'sha2', :'a') || jsonb_build_object('storage_path', :'b' || '/' || :'sha2'),
  tests.hlc(4, :'dev'))) ->> 'status', 'invalid', 'a path outside the user''s prefix is refused');
select is(tests.push1(:'dev', tests.change('collection_media', :'m_bad', pg_temp.media(:'col_b', :'sha2', :'a'),
  tests.hlc(4, :'dev'))) ->> 'status', 'forbidden_reference', 'another user''s collection is refused');

-- ---------------------------------------------------------------------------------------------
-- media_mark_uploaded (5)
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'dev', tests.change('collection_media', :'m2', pg_temp.media(:'apt', :'sha2', :'a'),
  tests.hlc(5, :'dev'))) as ignored \gset
select is(public.media_mark_uploaded(jsonb_build_object('protocol_version', 2, 'media_id', :'m2')) ->> 'status',
  'object_missing', 'media_mark_uploaded needs the object');
select tests.act_as_postgres();
select pg_temp.put_object(:'a' || '/' || :'sha2', interval '0 hours');
select tests.act_as('cm_a');
select is(public.media_mark_uploaded(jsonb_build_object('protocol_version', 2, 'media_id', :'m2')) ->> 'status',
  'applied', 'with the object, media_mark_uploaded applies');
select is((select state from public.collection_media where id = :'m2'), 'uploaded', 'the row reads uploaded');
select is(tests.push1(:'dev', tests.change('collection_media', :'m2', '{"state": "pending_upload"}',
  tests.hlc(6, :'dev'))) ->> 'status', 'applied', 'a late client state write is acknowledged');
select is((select state from public.collection_media where id = :'m2'), 'uploaded',
  'and loses to uploaded: the bytes are on the server');

-- ---------------------------------------------------------------------------------------------
-- Delete, RLS (3)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev', tests.change('collection_media', :'m1', null, tests.hlc(6, :'dev'), 'delete'))
  ->> 'status', 'applied', 'replacing a cover soft-deletes the old row');
select ok((select deleted_at is not null from public.collection_media where id = :'m1'), 'the old row is kept');
select is(array(select id from public.collection_media order by id), array(
  select unnest(array[:'m1', :'m2']::uuid[]) order by 1), 'RLS: a user reads their own rows and none of another''s');

-- ---------------------------------------------------------------------------------------------
-- Storage GC (8)
-- ---------------------------------------------------------------------------------------------
-- sha1: m1 deleted just now. sha_old: m_old deleted 31 days ago. sha_s: m_shared deleted 31 days ago and named by an
-- asset too. sha2: m2 live.

select tests.push(:'dev', jsonb_build_array(
  tests.change('collection_media', :'m_old', pg_temp.media(:'apt', :'sha_old', :'a'), tests.hlc(7, :'dev')),
  tests.change('collection_media', :'m_shared', pg_temp.media(:'apt', :'sha_s', :'a'), tests.hlc(7, :'dev')),
  tests.change('items', :'item', '{"type": "image", "captured_by": "web"}', tests.hlc(7, :'dev')),
  tests.change('assets', :'asset', jsonb_build_object('item_id', :'item', 'role', 'original',
    'acquisition', 'page_local', 'mime', 'image/jpeg', 'bytes', 10, 'sha256', :'sha_s', 'bucket', 'originals',
    'storage_path', :'a' || '/' || :'sha_s', 'state', 'pending_upload', 'origin_device_id', :'dev'),
    tests.hlc(7, :'dev')),
  tests.change('collection_media', :'m_old', null, tests.hlc(8, :'dev'), 'delete'),
  tests.change('collection_media', :'m_shared', null, tests.hlc(8, :'dev'), 'delete'))) as r \gset
select is(
  (select count(*) from jsonb_array_elements(:'r'::jsonb -> 'acks') a where a ->> 'status' <> 'applied'),
  0::bigint, 'two more covers, an item picture with the same bytes as one, and both covers deleted');
select tests.act_as_postgres();
update public.collection_media set deleted_at = now() - interval '31 days' where id in (:'m_old', :'m_shared');
update storage.objects set created_at = now() - interval '2 days' where name = :'a' || '/' || :'sha2';
select pg_temp.put_object(:'a' || '/' || :'sha1', interval '2 days');
select pg_temp.put_object(:'a' || '/' || :'sha_old', interval '40 days');
select pg_temp.put_object(:'a' || '/' || :'sha_s', interval '40 days');

select tests.act_as_service_role();
select ok(not (:'a' || '/' || :'sha2') = any(pg_temp.candidates(:'a')), 'a live row keeps its object');
select ok(not (:'a' || '/' || :'sha1') = any(pg_temp.candidates(:'a')),
  'a row deleted less than 30 days ago keeps its object');
select ok((:'a' || '/' || :'sha_old') = any(pg_temp.candidates(:'a')), 'a 31-day-deleted row''s object is collected');
select ok(not (:'a' || '/' || :'sha_s') = any(pg_temp.candidates(:'a')),
  'unless an asset names the same object');

-- The object of the live row m2 is removed under it.
select tests.act_as_postgres();
set local storage.allow_delete_query = 'true';
delete from storage.objects where name = :'a' || '/' || :'sha2';
select tests.act_as_service_role();
select public.storage_gc_done(jsonb_build_object('objects', jsonb_build_array(
  jsonb_build_object('bucket', 'originals', 'path', :'a' || '/' || :'sha2')))) as done \gset
select is((:'done'::jsonb ->> 'removed')::int, 1, 'storage_gc_done counts the removed object');
select is(:'done'::jsonb -> 'rearmed', jsonb_build_array(:'m2'), 'the media row that lost its object is reported');
select is((select state from public.collection_media where id = :'m2'), 'pending_upload',
  'it goes back to pending_upload so the browser with the bytes uploads them again');

-- ---------------------------------------------------------------------------------------------
-- Pull order, account purge (2)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select ok(array_position(app_private.pull_entities(), 'collection_media')
  > array_position(app_private.pull_entities(), 'page_blocks'), 'collection_media is pulled after page_blocks');
create function pg_temp.empty_account(p_uid uuid) returns boolean
language plpgsql
as $$
declare
  v_table text;
begin
  foreach v_table in array app_private.account_tables() loop
    execute format('delete from public.%I t where t.user_id = $1', v_table) using p_uid;
  end loop;
  return not exists (select 1 from public.collection_media where user_id = p_uid);
end;
$$;
select ok('collection_media' = any(app_private.account_tables()) and pg_temp.empty_account(:'a'),
  'the account purge empties collection_media');

select * from finish();
rollback;
