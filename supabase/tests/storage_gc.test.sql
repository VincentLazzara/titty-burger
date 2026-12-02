-- pgtap:storage_gc (WP-0.5d, docs/dev-plan/03 Storage): storage_gc_candidates lists objects older than 24 h that
-- no assets row references; two items that share an object keep it until both are purged; storage_gc_done sends an
-- asset whose object was removed under it back to pending_upload; a worker asset becomes failed and its job runs
-- again; one storage_gc job per day.
-- The candidate list covers the whole local stack, at most 1000 objects in bucket and path order, so other tests'
-- old orphans could fill it before this test's objects. Inside this test's transaction (rolled back at the end,
-- so nothing of the stack changes) other users' objects are dated now, which leaves them out of the list, and
-- checks look only at this test's paths.
begin;
select plan(27);

select tests.create_user('gc_a') as a \gset
select gen_random_uuid() as dev1 \gset
select gen_random_uuid() as i1, gen_random_uuid() as i2, gen_random_uuid() as i3, gen_random_uuid() as i4,
       gen_random_uuid() as a1, gen_random_uuid() as a2, gen_random_uuid() as a3, gen_random_uuid() as a4 \gset
select encode(sha256('gc-shared'::bytea), 'hex') as sha_s, encode(sha256('gc-old'::bytea), 'hex') as sha_old,
       encode(sha256('gc-young'::bytea), 'hex') as sha_young, encode(sha256('gc-failed'::bytea), 'hex') as sha_f,
       encode(sha256('gc-race'::bytea), 'hex') as sha_r \gset

create function pg_temp.asset(p_item uuid, p_sha text, p_uid uuid, p_device uuid) returns jsonb
language sql
as $$
  select jsonb_build_object('item_id', p_item, 'role', 'original', 'acquisition', 'page_local', 'mime', 'image/jpeg',
    'bytes', 10, 'sha256', p_sha, 'bucket', 'originals', 'storage_path', p_uid || '/' || p_sha,
    'state', 'pending_upload', 'origin_device_id', p_device)
$$;
create function pg_temp.put_object(p_path text, p_age interval) returns void
language sql
as $$
  insert into storage.objects (bucket_id, name, metadata, created_at)
  values ('originals', p_path, '{"size": 10}', now() - p_age)
$$;
-- Other users' old objects, dated now until this transaction rolls back (locked in path order, so two runs of
-- this test at once do not deadlock).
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
-- This test's candidate paths, as the service role sees them.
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
grant execute on function pg_temp.asset(uuid, text, uuid, uuid) to authenticated;
grant execute on function pg_temp.candidates(uuid) to service_role;
grant execute on function pg_temp.hide_others(uuid) to service_role;

select pg_temp.put_object(:'a' || '/' || :'sha_s', interval '2 days');
select pg_temp.put_object(:'a' || '/' || :'sha_old', interval '25 hours');
select pg_temp.put_object(:'a' || '/' || :'sha_young', interval '23 hours');
select pg_temp.put_object(:'a' || '/' || :'sha_f', interval '3 days');

select tests.act_as('gc_a');
select tests.register_device(:'dev1', 'mac') as ignored \gset
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'i1', '{"type": "image", "captured_by": "extension", "source_url": "https://a.example/1"}',
    tests.hlc(1, :'dev1')),
  tests.change('items', :'i2', '{"type": "image", "captured_by": "mac", "source_url": "https://b.example/2"}',
    tests.hlc(1, :'dev1')),
  tests.change('items', :'i3', '{"type": "image", "captured_by": "mac"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'a1', pg_temp.asset(:'i1', :'sha_s', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('assets', :'a2', pg_temp.asset(:'i2', :'sha_s', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('assets', :'a3', pg_temp.asset(:'i3', :'sha_f', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('assets', :'a3', '{"state": "failed"}', tests.hlc(2, :'dev1')))) as ignored \gset
select is(
  (select count(distinct storage_path) from public.assets where id in (:'a1', :'a2')), 1::bigint,
  'two items share one object');

-- ---------------------------------------------------------------------------------------------
-- Candidates
-- ---------------------------------------------------------------------------------------------

select tests.act_as_service_role();
select is(pg_temp.candidates(:'a'), array[:'a' || '/' || :'sha_old'],
  'only the unreferenced object older than 24 h is listed');
select ok(not (:'a' || '/' || :'sha_young') = any(pg_temp.candidates(:'a')), 'an orphan younger than 24 h is kept');
select ok(not (:'a' || '/' || :'sha_f') = any(pg_temp.candidates(:'a')), 'a failed asset still keeps its object');
select is(jsonb_array_length(public.storage_gc_candidates('{"limit": 1}') -> 'objects'), 1, 'limit caps the list');

select tests.act_as('gc_a');
select tests.push1(:'dev1', tests.change('items', :'i1', null, null, 'purge')) as ignored \gset
select tests.act_as_service_role();
select ok(not exists (select 1 from public.assets where id = :'a1'), 'purging one item deletes its asset row');
select ok(not (:'a' || '/' || :'sha_s') = any(pg_temp.candidates(:'a')),
  'the shared object stays while the other item references it');
select tests.act_as('gc_a');
select tests.push1(:'dev1', tests.change('items', :'i2', null, null, 'purge')) as ignored \gset
select tests.act_as_service_role();
select ok((:'a' || '/' || :'sha_s') = any(pg_temp.candidates(:'a')),
  'once no asset references it, the shared object is listed');

-- ---------------------------------------------------------------------------------------------
-- storage_gc_done: an object removed after a new asset referenced it
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select pg_temp.put_object(:'a' || '/' || :'sha_r', interval '2 days');
select tests.act_as_service_role();
select ok((:'a' || '/' || :'sha_r') = any(pg_temp.candidates(:'a')), 'the orphan is a candidate');
select tests.act_as('gc_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'i4', '{"type": "image", "captured_by": "mac"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'a4', pg_temp.asset(:'i4', :'sha_r', :'a', :'dev1'), tests.hlc(1, :'dev1')))) as ignored \gset
select is(public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', :'a4')) ->> 'status',
  'applied', 'meanwhile the same bytes are saved again and marked uploaded');
select tests.act_as_postgres();
set local storage.allow_delete_query = 'true';
delete from storage.objects where name = :'a' || '/' || :'sha_r';
select tests.act_as_service_role();
select public.storage_gc_done(jsonb_build_object('objects', jsonb_build_array(
  jsonb_build_object('bucket', 'originals', 'path', :'a' || '/' || :'sha_r'),
  jsonb_build_object('bucket', 'originals', 'path', :'a' || '/' || :'sha_old')))) as done \gset
select is((:'done'::jsonb ->> 'removed')::int, 1, 'storage_gc_done counts the removed object');
select is(:'done'::jsonb -> 'still_present', jsonb_build_array(jsonb_build_object('bucket', 'originals',
  'path', :'a' || '/' || :'sha_old')), 'an object that is still there is reported');
select is(:'done'::jsonb -> 'rearmed', jsonb_build_array(:'a4'), 'the asset that lost its object is reported');
select is((select state from public.assets where id = :'a4'), 'pending_upload',
  'that asset goes back to pending_upload so its device uploads it again');

-- ---------------------------------------------------------------------------------------------
-- storage_gc_done: worker assets that lost their object
-- ---------------------------------------------------------------------------------------------
-- The polish jobs of products wp1 and wp2 write polished assets whose bytes equal an orphan object; the GC removes
-- the orphan after both jobs completed. wp2 is in Trash by then.

select gen_random_uuid() as wp1, gen_random_uuid() as wp2, gen_random_uuid() as wc1, gen_random_uuid() as wc2,
       gen_random_uuid() as wpol1, gen_random_uuid() as wpol2, encode(sha256('gc-cover'::bytea), 'hex') as sha_wc,
       encode(sha256('gc-polished'::bytea), 'hex') as sha_pol \gset
select tests.act_as('gc_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'wp1', '{"type": "product", "captured_by": "mac"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'wp2', '{"type": "product", "captured_by": "mac"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'wc1', pg_temp.asset(:'wp1', :'sha_wc', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('assets', :'wc2', pg_temp.asset(:'wp2', :'sha_wc', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('product_details', :'wp1', '{"price": 10}', tests.hlc(1, :'dev1')),
  tests.change('product_details', :'wp2', '{"price": 20}', tests.hlc(1, :'dev1')),
  tests.change('items', :'wp1', jsonb_build_object('cover_asset_id', :'wc1'), tests.hlc(2, :'dev1')),
  tests.change('items', :'wp2', jsonb_build_object('cover_asset_id', :'wc2'), tests.hlc(2, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select pg_temp.put_object(:'a' || '/' || :'sha_wc', interval '0');
insert into storage.objects (bucket_id, name, metadata, created_at)
values ('derived', :'a' || '/' || :'sha_pol', '{"size": 20}', now() - interval '2 days');
select tests.act_as('gc_a');
select public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', :'wc1')) as ignored1,
       public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', :'wc2')) as ignored2 \gset
-- A worker claim, without reading the shared polish queue.
select tests.act_as_postgres();
update app_private.jobs set state = 'running', claim_token = gen_random_uuid(), attempts = 1
where item_id in (:'wp1', :'wp2') and kind = 'polish' and state = 'queued';
select id as wjob1, claim_token as wtok1, input_key as wkey1 from app_private.jobs where item_id = :'wp1' and kind = 'polish' \gset
select id as wjob2, claim_token as wtok2, input_key as wkey2 from app_private.jobs where item_id = :'wp2' and kind = 'polish' \gset
create function pg_temp.complete(p_job uuid, p_token uuid, p_key text, p_out uuid, p_sha text) returns text
language sql
as $$
  select public.job_complete(jsonb_build_object('job_id', p_job, 'claim_token', p_token, 'input_key', p_key,
    'outputs', jsonb_build_array(jsonb_build_object('entity', 'assets', 'id', p_out, 'fields',
      jsonb_build_object('role', 'polished', 'mime', 'image/png', 'bytes', 20, 'sha256', p_sha))))) ->> 'status'
$$;
grant execute on function pg_temp.complete(uuid, uuid, text, uuid, text) to service_role;
select tests.act_as_service_role();
select is(array[pg_temp.complete(:'wjob1', :'wtok1', :'wkey1', :'wpol1', :'sha_pol'),
                pg_temp.complete(:'wjob2', :'wtok2', :'wkey2', :'wpol2', :'sha_pol')], array['done', 'done'],
  'two polish jobs write polished assets with the bytes of an orphan object');
select tests.act_as('gc_a');
select tests.push1(:'dev1', tests.change('items', :'wp2', null, tests.hlc(3, :'dev1'), 'delete')) as ignored \gset
select tests.act_as_postgres();
set local storage.allow_delete_query = 'true';
delete from storage.objects where bucket_id = 'derived' and name = :'a' || '/' || :'sha_pol';
select tests.act_as_service_role();
select public.storage_gc_done(jsonb_build_object('objects', jsonb_build_array(
  jsonb_build_object('bucket', 'derived', 'path', :'a' || '/' || :'sha_pol')))) as wdone \gset
select is(:'wdone'::jsonb -> 'rearmed', '[]'::jsonb, 'worker assets are not sent back to pending_upload');
select is(:'wdone'::jsonb -> 'failed', (select jsonb_agg(x order by x) from unnest(array[:'wpol1', :'wpol2']) x),
  'both worker assets are reported failed');
select is(:'wdone'::jsonb -> 'requeued', jsonb_build_array(:'wjob1'), 'the job of the live item is reported requeued');
select tests.act_as_postgres();
select results_eq(format('select id::text, state from public.assets where id in (%L, %L) order by id', :'wpol1', :'wpol2'),
  format('select x, %L::text from unnest(array[%L, %L]) x order by x', 'failed', :'wpol1', :'wpol2'),
  'the worker assets become failed, so no client waits for an upload that never comes');
select results_eq(format('select state, attempts, msg_id is not null from app_private.jobs where id = %L', :'wjob1'),
  $$values ('queued'::text, 0, true)$$, 'the job that wrote the lost object runs again');
select is((select polish_state from public.product_details where id = :'wp1'), 'pending', 'polish_state follows the job');
select is((select state from app_private.jobs where id = :'wjob2'), 'cancelled',
  'the job of an item in Trash is cancelled, not run');
select tests.act_as('gc_a');
select tests.push1(:'dev1', tests.change('items', :'wp2', null, tests.hlc(4, :'dev1'), 'restore')) as ignored \gset
select tests.act_as_postgres();
select results_eq(format('select state, msg_id is not null from app_private.jobs where id = %L', :'wjob2'),
  $$values ('queued'::text, true)$$, 'restoring the item runs the job again');

-- ---------------------------------------------------------------------------------------------
-- The nightly storage_gc job and grants
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select app_private.schedule_storage_gc(timestamptz '2031-01-02 03:00:00+00') as gc_job \gset
select is(app_private.schedule_storage_gc(timestamptz '2031-01-02 23:59:00+00'), null::uuid,
  'one storage_gc job per UTC day');
select results_eq(format('select kind, user_id, item_id, state from app_private.jobs where id = %L', :'gc_job'),
  $$values ('storage_gc'::text, null::uuid, null::uuid, 'queued'::text)$$,
  'the storage_gc job belongs to no user and is queued');
select ok(exists (select 1 from pgmq.q_maintenance q join app_private.jobs j on j.msg_id = q.msg_id
                  where j.id = :'gc_job'), 'it is on the maintenance queue');
select tests.act_as('gc_a');
select throws_ok($$select public.storage_gc_candidates('{}')$$, '42501', null,
  'authenticated cannot call storage_gc_candidates');

select * from finish();
rollback;
