-- pgtap:polish_mine (WP-10.18, ADR-0014): the web library cuts out product photos in the browser and works the
-- server's polish jobs through user-scoped RPCs. polish_claim_mine claims one of the caller's own polish jobs
-- whose queue message is visible (queued, or running with a lapsed lease), newest first, and hides the message
-- for the lease, so the server worker does not take it meanwhile; a reclaim at max_attempts fails the job as
-- job_claim does. polish_heartbeat_mine, polish_complete_mine and polish_fail_mine accept only the caller's own
-- polish jobs and reuse job_heartbeat, job_complete and job_fail: claim token, input_key, superseded and
-- cancelled rules. polish_complete_mine writes exactly one polished asset (acquisition worker, bucket derived,
-- '{uid}/{sha256}', WebP or PNG) and needs its object in Storage. It names only id, sha256, bytes, mime, width and
-- height (role, bucket and path, if sent, must be polished, derived and '{uid}/{sha256}'), and an id that is
-- already an asset is refused, so a completion cannot overwrite a cover. polish_fail_mine with release true hands
-- the claim back (stop): queued, visible now, and the attempt is not counted. Another user's job, an archive job,
-- anon and service_role are refused.
-- Hosted cut-outs (WP-10.63, ADR-0021 §2): polish_complete_mine also takes the raw cut-out (role cutout) and writes
-- it first; the server sets both sources (cut-out -> cover, polished -> cut-out) and edit_params {run, model}. The
-- claim reply's top-level cutout names the stored cut-out of the same cover and run, and asset.source_cutout_id
-- reuses only that one. polish_cutout_begin_mine needs the running claim, records each fal attempt and keeps the
-- daily cap (UTC day); polish_cutout_end_mine records the outcome once; prune_cutout_calls keeps 90 days.
begin;
select plan(117);

select tests.create_user('pm_a') as a \gset
select tests.create_user('pm_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as p1, gen_random_uuid() as p2, gen_random_uuid() as p3, gen_random_uuid() as p4,
       gen_random_uuid() as c1, gen_random_uuid() as c2, gen_random_uuid() as c3, gen_random_uuid() as c4,
       gen_random_uuid() as art1, gen_random_uuid() as pol1, gen_random_uuid() as pol2,
       gen_random_uuid() as p5, gen_random_uuid() as c5, gen_random_uuid() as p6, gen_random_uuid() as c6,
       gen_random_uuid() as cut6, gen_random_uuid() as pol6, gen_random_uuid() as pol7 \gset
select encode(sha256('pm-c1'::bytea), 'hex') as sha_c1, encode(sha256('pm-c2'::bytea), 'hex') as sha_c2,
       encode(sha256('pm-c3'::bytea), 'hex') as sha_c3, encode(sha256('pm-c4'::bytea), 'hex') as sha_c4,
       encode(sha256('pm-c5'::bytea), 'hex') as sha_c5,
       encode(sha256('pm-pol1'::bytea), 'hex') as sha_pol1, encode(sha256('pm-c6'::bytea), 'hex') as sha_c6,
       encode(sha256('pm-cut6'::bytea), 'hex') as sha_cut6, encode(sha256('pm-pol6'::bytea), 'hex') as sha_pol6,
       encode(sha256('pm-pol7'::bytea), 'hex') as sha_pol7 \gset

\set fns '{public.polish_claim_mine(jsonb),public.polish_heartbeat_mine(jsonb),public.polish_complete_mine(jsonb),public.polish_fail_mine(jsonb),public.polish_cutout_begin_mine(jsonb),public.polish_cutout_end_mine(jsonb)}'

create function pg_temp.asset(p_item uuid, p_sha text, p_uid uuid, p_device uuid) returns jsonb
language sql
as $$
  select jsonb_build_object('item_id', p_item, 'role', 'original', 'acquisition', 'page_local', 'mime', 'image/jpeg',
    'bytes', 10, 'sha256', p_sha, 'bucket', 'originals', 'storage_path', p_uid || '/' || p_sha,
    'state', 'pending_upload', 'origin_device_id', p_device)
$$;
create function pg_temp.put_object(p_bucket text, p_path text, p_size bigint) returns void
language sql
as $$
  insert into storage.objects (bucket_id, name, metadata) values (p_bucket, p_path, jsonb_build_object('size', p_size))
$$;
-- A product with an uploaded cover: its polish job is queued.
create function pg_temp.product(p_item uuid, p_cover uuid, p_sha text, p_uid uuid, p_device uuid, p_n int)
returns void
language plpgsql
as $$
begin
  perform tests.push(p_device, jsonb_build_array(
    tests.change('items', p_item, '{"type": "product", "captured_by": "extension", "title": "Lamp"}', tests.hlc(p_n, p_device)),
    tests.change('assets', p_cover, pg_temp.asset(p_item, p_sha, p_uid, p_device), tests.hlc(p_n, p_device)),
    tests.change('product_details', p_item, '{"price": 40}', tests.hlc(p_n, p_device)),
    tests.change('items', p_item, jsonb_build_object('cover_asset_id', p_cover), tests.hlc(p_n + 1, p_device))));
  perform tests.act_as_postgres();
  perform pg_temp.put_object('originals', p_uid || '/' || p_sha, 10);
  perform tests.act_as(p_uid);
  perform public.asset_mark_uploaded(jsonb_build_object('protocol_version', 2, 'asset_id', p_cover));
end;
$$;
create function pg_temp.job(p_item uuid, p_kind text default 'polish') returns app_private.jobs
language sql
as $$
  select * from app_private.jobs where item_id = p_item and kind = p_kind
  order by (state in ('waiting_for_input', 'queued', 'running')) desc, updated_at desc limit 1
$$;
create function pg_temp.vt(p_job uuid) returns timestamptz
language sql
as $$
  select m.vt from pgmq.q_polish m where m.msg_id = (select msg_id from app_private.jobs where id = p_job)
$$;
create function pg_temp.claim_mine(p_extra jsonb default '{}') returns jsonb
language sql
as $$
  select public.polish_claim_mine(jsonb_build_object('protocol_version', 2) || p_extra)
$$;
create function pg_temp.call(p_fn text, p jsonb) returns jsonb
language plpgsql
as $$
declare
  v jsonb;
begin
  execute format('select public.%I($1)', p_fn) into v using jsonb_build_object('protocol_version', 2) || p;
  return v;
end;
$$;
create function pg_temp.call_state(p_fn regprocedure) returns text
language plpgsql
as $$
begin
  execute format('select %s(''{"protocol_version": 2}''::jsonb)', p_fn::regproc);
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
-- The server worker's claims of p_user's jobs only (the shared local stack has other users' messages).
create function pg_temp.server_claims(p_user uuid) returns jsonb
language sql
as $$
  select coalesce(jsonb_agg(j), '[]'::jsonb)
  from jsonb_array_elements(public.job_claim(jsonb_build_object('queue', 'polish', 'max', 50, 'vt_seconds', 10))
    -> 'jobs') j
  where j ->> 'user_id' = p_user::text
$$;
grant execute on function pg_temp.asset(uuid, text, uuid, uuid), pg_temp.product(uuid, uuid, text, uuid, uuid, int),
  pg_temp.claim_mine(jsonb), pg_temp.call(text, jsonb) to authenticated;
grant execute on function pg_temp.call_state(regprocedure) to anon, authenticated, service_role;
grant execute on function pg_temp.server_claims(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Catalog and grants (4)
-- ---------------------------------------------------------------------------------------------

select is(array(select f from unnest(:'fns'::text[]) f where to_regprocedure(f) is null), '{}'::text[],
  'the six RPCs exist');
select is(
  array(select f from unnest(:'fns'::text[]) f
        where not has_function_privilege('authenticated', f, 'EXECUTE')
           or has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('public', f, 'EXECUTE')
           or has_function_privilege('service_role', f, 'EXECUTE')),
  '{}'::text[], 'they are executable by authenticated only');
select is(
  array(select p.oid::regprocedure::text from pg_proc p
        where p.oid = any(:'fns'::text[]::regprocedure[])
          and not (p.prosecdef and p.proconfig @> array['search_path=""', 'statement_timeout=30s'])),
  '{}'::text[], 'they are SECURITY DEFINER with an empty search_path and a 30 s timeout');
select tests.act_as_anon();
select is(array(select pg_temp.call_state(f::regprocedure) from unnest(:'fns'::text[]) f),
  array['42501', '42501', '42501', '42501', '42501', '42501'], 'anon cannot call them');
select tests.act_as_postgres();

-- ---------------------------------------------------------------------------------------------
-- Setup: A has products p1 and p2 (queued polish jobs) and an article; B has nothing queued.
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_a');
select tests.register_device(:'dev_a', 'web') as ignored \gset
select pg_temp.product(:'p1', :'c1', :'sha_c1', :'a', :'dev_a', 1);
select pg_temp.product(:'p2', :'c2', :'sha_c2', :'a', :'dev_a', 3);
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'art1', '{"type": "article", "captured_by": "extension", "source_url": "https://example.com/a"}',
    tests.hlc(9, :'dev_a')))) as ignored \gset
select tests.act_as('pm_b');
select tests.register_device(:'dev_b', 'web') as ignored \gset
select tests.act_as_postgres();
select is((pg_temp.job(:'p1')).state, 'queued', 'p1 has a queued polish job');
select is((pg_temp.job(:'art1', 'archive')).state, 'queued', 'the article has a queued archive job');

-- ---------------------------------------------------------------------------------------------
-- Protocol and roles (2)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_a');
select is(public.polish_claim_mine('{}') -> 'upgrade_required', 'true'::jsonb,
  'a call without protocol_version needs an upgrade');
select tests.act_as_service_role();
select is(pg_temp.call_state('public.polish_claim_mine(jsonb)'), '42501', 'service_role cannot call polish_claim_mine');

-- ---------------------------------------------------------------------------------------------
-- Claim (12)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_b');
select is(pg_temp.claim_mine() ->> 'status', 'none', 'B claims none of A''s jobs');
select tests.act_as('pm_a');
select pg_temp.claim_mine('{"vt_seconds": 300}') as claim_a \gset
select is(:'claim_a'::jsonb ->> 'status', 'claimed', 'A claims a job');
select is(:'claim_a'::jsonb -> 'job' ->> 'item_id', :'p2', 'the newest job first');
select is(:'claim_a'::jsonb -> 'job' -> 'inputs' -> 'assets' -> 0 ->> 'path', :'a' || '/' || :'sha_c2',
  'the claim names the cover object');
select is(:'claim_a'::jsonb -> 'job' -> 'params', '{}'::jsonb, 'and the polish params');
select tests.act_as_postgres();
select is(:'claim_a'::jsonb -> 'job' ->> 'input_key', (pg_temp.job(:'p2')).input_key, 'and the input_key');
select results_eq(format('select state, attempts, claim_token::text from pg_temp.job(%L)', :'p2'),
  format('values (%L::text, 1, %L::text)', 'running', :'claim_a'::jsonb -> 'job' ->> 'claim_token'),
  'the job runs with the claim token and one attempt');
select ok(pg_temp.vt((pg_temp.job(:'p2')).id) > now() + interval '250 seconds', 'its message is hidden for the lease');
-- p1 is hidden for this check only, so the worker's claim can show what it does with p2.
select pgmq.set_vt('polish', (pg_temp.job(:'p1')).msg_id, 60) as ignored \gset
select tests.act_as_service_role();
select is(pg_temp.server_claims(:'a'), '[]'::jsonb, 'the server worker does not take the job during the lease');
select tests.act_as_postgres();
select pgmq.set_vt('polish', (pg_temp.job(:'p1')).msg_id, 0) as ignored \gset
select tests.act_as('pm_a');
select pg_temp.claim_mine() as claim_a1 \gset
select is(:'claim_a1'::jsonb -> 'job' ->> 'item_id', :'p1', 'the next claim takes the other product');
select is(pg_temp.claim_mine() ->> 'status', 'none', 'then nothing: the archive job is not a polish job');
select tests.act_as_postgres();
select is((pg_temp.job(:'art1', 'archive')).state, 'queued', 'the archive job is untouched');

select (pg_temp.job(:'p2')).id as job2, (pg_temp.job(:'p1')).id as job1,
       (pg_temp.job(:'art1', 'archive')).id as job_art \gset
select :'claim_a'::jsonb -> 'job' ->> 'claim_token' as tok2, :'claim_a1'::jsonb -> 'job' ->> 'claim_token' as tok1 \gset

-- ---------------------------------------------------------------------------------------------
-- Heartbeat (4)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_b');
select is(pg_temp.call('polish_heartbeat_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2')) ->> 'status',
  'invalid', 'B cannot heartbeat A''s job, even with its token');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_heartbeat_mine', jsonb_build_object('job_id', :'job_art', 'claim_token', :'tok2')) ->> 'status',
  'invalid', 'an archive job is not A''s polish job');
select is(pg_temp.call('polish_heartbeat_mine',
  jsonb_build_object('job_id', :'job2', 'claim_token', gen_random_uuid())) ->> 'status',
  'superseded', 'a stale token is superseded');
select is(pg_temp.call('polish_heartbeat_mine',
  jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2', 'vt_seconds', 900)) ->> 'status', 'ok',
  'the holder renews the lease');

-- ---------------------------------------------------------------------------------------------
-- Complete (23)
-- ---------------------------------------------------------------------------------------------

select jsonb_build_object('id', :'pol1', 'sha256', :'sha_pol1', 'bytes', 20, 'mime', 'image/webp',
  'width', 1024, 'height', 1024) as asset1 \gset
select tests.act_as('pm_b');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', 'x', 'asset', :'asset1'::jsonb)) ->> 'status',
  'invalid', 'B cannot complete A''s job');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', 'asset:other', 'asset', :'asset1'::jsonb)) ->> 'status', 'superseded',
  'another input_key is superseded');
select tests.act_as_postgres();
select (pg_temp.job(:'p2')).input_key as key2 \gset
select tests.act_as('pm_a');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb)) ->> 'status', 'invalid',
  'without the object in Storage the output is refused');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || '{"mime": "text/html"}')) ->> 'status', 'invalid',
  'a cut-out is WebP or PNG');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || '{"sha256": "../x"}')) ->> 'status', 'invalid',
  'the sha256 must be a hash');
select tests.act_as_postgres();
select is((select count(*)::int from public.assets where item_id = :'p2' and role = 'polished'), 0,
  'refused completions wrote nothing');
select pg_temp.put_object('derived', :'a' || '/' || :'sha_pol1', 20);
select tests.act_as('pm_a');
-- An id that is already an asset: job_output upserts as actor worker, so it would rewrite the cover's role,
-- bucket and path (and orphan its object), or move another item's asset onto this item.
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || jsonb_build_object('id', :'c2'))) -> 'error' ->> 'field', 'id',
  'the id of the item''s own cover is refused');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || jsonb_build_object('id', :'c1'))) -> 'error' ->> 'field', 'id',
  'and the id of another item''s asset');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', gen_random_uuid(),
  'input_key', :'key2', 'asset', :'asset1'::jsonb || jsonb_build_object('id', :'c2'))) ->> 'status', 'superseded',
  'a stale claim with a taken id is still superseded');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', 'asset:other', 'asset', :'asset1'::jsonb || jsonb_build_object('id', :'c2'))) ->> 'status',
  'superseded', 'and so is another input_key with a taken id');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || '{"role": "original"}')) -> 'error' ->> 'field', 'role',
  'a role other than polished is refused');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || '{"bucket": "originals"}')) -> 'error' ->> 'field', 'bucket',
  'a bucket other than derived is refused');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || jsonb_build_object('storage_path', :'a' || '/' || :'sha_c2')))
  -> 'error' ->> 'field', 'storage_path', 'a path other than {uid}/{sha256} is refused');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || '{"state": "pending_upload", "source_image_url": "https://x.test/"}'))
  -> 'error' ->> 'field', 'asset', 'a field the call does not name is refused');
select tests.act_as_postgres();
select results_eq(
  format('select id, item_id, role, bucket, storage_path, job_id from public.assets where id in (%L, %L) order by role, item_id',
    :'c1', :'c2'),
  format('select * from (values (%L::uuid, %L::uuid, %L::text, %L::text, %L::text, null::uuid), (%L, %L, %L, %L, %L, null))
          v order by 3, 2',
    :'c1', :'p1', 'original', 'originals', :'a' || '/' || :'sha_c1', :'c2', :'p2', 'original', 'originals',
    :'a' || '/' || :'sha_c2'),
  'the covers are unchanged');
select tests.act_as('pm_a');
select pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb || jsonb_build_object('role', 'polished', 'bucket', 'derived',
  'storage_path', :'a' || '/' || :'sha_pol1'))) as done2 \gset
select is(:'done2'::jsonb ->> 'status', 'done', 'the holder completes with the uploaded object');
select tests.act_as_postgres();
select results_eq(
  format('select role, acquisition, bucket, storage_path, state, mime, bytes::int, width, height, job_id, source_image_url
          from public.assets where id = %L', :'pol1'),
  format('values (%L::text, %L::text, %L::text, %L::text, %L::text, %L::text, 20, 1024, 1024, %L::uuid, null::text)',
    'polished', 'worker', 'derived', :'a' || '/' || :'sha_pol1', 'uploaded', 'image/webp', :'job2'),
  'one polished asset: acquisition worker, derived, the job');
select is((select polish_state from public.product_details where id = :'p2'), 'ready', 'polish_state is ready');
select is((pg_temp.job(:'p2')).state, 'done', 'the job is done');
select is((select count(*)::int from pgmq.q_polish where msg_id = (pg_temp.job(:'p2')).msg_id), 0,
  'its message left the queue');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job2', 'claim_token', :'tok2',
  'input_key', :'key2', 'asset', :'asset1'::jsonb)) ->> 'status', 'done',
  'a repeated completion answers done (its asset id is now taken, by this job)');
select tests.act_as_postgres();
select is((select count(*)::int from public.assets where item_id = :'p2' and role = 'polished'), 1,
  'and writes no second asset');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'job1', 'claim_token', :'tok1',
  'input_key', 'x', 'asset', '"nope"'::jsonb)) ->> 'status', 'invalid', 'asset must be an object');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', 'not-a-uuid', 'claim_token', :'tok1')) ->> 'status',
  'invalid', 'a job_id that is not a uuid is invalid');

-- ---------------------------------------------------------------------------------------------
-- Fail (8)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_b');
select is(pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', :'job1', 'claim_token', :'tok1',
  'error', 'x', 'retryable', false)) ->> 'status', 'invalid', 'B cannot fail A''s job');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', :'job1', 'claim_token', :'tok1',
  'error', 'The cut-out model could not be loaded.', 'retryable', true)) ->> 'status', 'queued',
  'a passing failure queues the job again');
select tests.act_as_postgres();
select ok((pg_temp.job(:'p1')).next_attempt_at > now() and pg_temp.vt(:'job1') > now(),
  'after the backoff (the message stays hidden)');
select tests.act_as('pm_a');
select is(pg_temp.claim_mine() ->> 'status', 'none', 'so the browser does not claim it during the backoff');
select tests.act_as_postgres();
select pgmq.set_vt('polish', (pg_temp.job(:'p1')).msg_id, 0) as ignored \gset
update app_private.jobs set next_attempt_at = now() where id = :'job1';
select tests.act_as('pm_a');
select pg_temp.claim_mine() as claim_b \gset
select is(:'claim_b'::jsonb -> 'job' ->> 'attempts', '2', 'after it, the job is claimed again (attempt 2)');
select is(pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', :'job1',
  'claim_token', :'claim_b'::jsonb -> 'job' ->> 'claim_token', 'error', 'Couldn''t isolate the item', 'retryable', false))
  ->> 'status', 'failed', 'a mask guard failure fails the job');
select tests.act_as_postgres();
select results_eq(format('select state, last_error from pg_temp.job(%L)', :'p1'),
  $$values ('failed'::text, 'Couldn''t isolate the item'::text)$$, 'with the error');
select is((select polish_state from public.product_details where id = :'p1'), 'failed',
  'and polish_state failed (the card keeps the original)');
select tests.act_as('pm_a');
select throws_ok(format($q$select pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', %L, 'claim_token', %L,
  'error', 'x', 'outcome', 'unsupported'))$q$, :'job1', :'tok1'), '22023', null, 'polish has no unsupported outcome');

-- ---------------------------------------------------------------------------------------------
-- Leases shared with the server worker (6)
-- ---------------------------------------------------------------------------------------------

select pg_temp.product(:'p3', :'c3', :'sha_c3', :'a', :'dev_a', 11);
select tests.act_as_service_role();
select pg_temp.server_claims(:'a') as server_claim \gset
select tests.act_as('pm_a');
select is(pg_temp.claim_mine() ->> 'status', 'none', 'a job the server worker holds is not claimed');
select tests.act_as_postgres();
select pgmq.set_vt('polish', (pg_temp.job(:'p3')).msg_id, 0) as ignored \gset
select tests.act_as('pm_a');
select pg_temp.claim_mine() as claim_c \gset
select is(:'claim_c'::jsonb -> 'job' ->> 'item_id', :'p3', 'after its lease lapsed, the browser claims it');
select tests.act_as_postgres();
select (pg_temp.job(:'p3')).id as job3, (pg_temp.job(:'p3')).input_key as key3 \gset
select tests.act_as_service_role();
select is(public.job_complete(jsonb_build_object('job_id', :'job3',
  'claim_token', :'server_claim'::jsonb -> 0 ->> 'claim_token', 'input_key', :'key3',
  'outputs', '[]'::jsonb)) ->> 'status', 'superseded', 'and the worker''s old claim is superseded');

select tests.act_as('pm_a');
select pg_temp.product(:'p4', :'c4', :'sha_c4', :'a', :'dev_a', 13);
select tests.act_as_postgres();
update app_private.jobs set state = 'running', claim_token = gen_random_uuid(), attempts = max_attempts
where id = (pg_temp.job(:'p4')).id;
select tests.act_as('pm_a');
select is(pg_temp.claim_mine() ->> 'status', 'none', 'a reclaim at max_attempts claims nothing');
select tests.act_as_postgres();
select results_eq(format('select state, last_error from pg_temp.job(%L)', :'p4'),
  $$values ('failed'::text, 'The worker stopped before the job finished.'::text)$$,
  'it fails the job (dead letter), as job_claim does');
select is((select polish_state from public.product_details where id = :'p4'), 'failed', 'polish_state failed');

-- ---------------------------------------------------------------------------------------------
-- Release: stopping hands the claim back without spending an attempt (11)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_a');
select pg_temp.product(:'p5', :'c5', :'sha_c5', :'a', :'dev_a', 15);
select pg_temp.claim_mine() as claim_e \gset
select is(:'claim_e'::jsonb -> 'job' ->> 'item_id', :'p5', 'A claims p5');
select :'claim_e'::jsonb -> 'job' ->> 'job_id' as job5, :'claim_e'::jsonb -> 'job' ->> 'claim_token' as tok5 \gset
select tests.act_as('pm_b');
select is(pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', :'job5', 'claim_token', :'tok5',
  'release', true)) ->> 'status', 'invalid', 'B cannot release A''s job');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', :'job5', 'claim_token', gen_random_uuid(),
  'release', true)) ->> 'status', 'superseded', 'a stale token cannot release');
select throws_ok(format($q$select pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', %L, 'claim_token', %L,
  'release', 'yes'))$q$, :'job5', :'tok5'), '22023', null, 'release is a boolean');
select throws_ok(format($q$select pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', %L, 'claim_token', %L,
  'release', true, 'retryable', 'yes'))$q$, :'job5', :'tok5'), '22023', null, 'retryable is a boolean on release too');
select is(pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', :'job5', 'claim_token', :'tok5',
  'release', true)) ->> 'status', 'released', 'the holder releases the job');
select tests.act_as_postgres();
select results_eq(format('select state, claim_token, attempts, last_error, next_attempt_at from pg_temp.job(%L)', :'p5'),
  $$values ('queued'::text, null::uuid, 0, null::text, null::timestamptz)$$,
  'it is queued again, and the attempt is not counted');
select ok(pg_temp.vt(:'job5') <= clock_timestamp(), 'its message is visible at once');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_heartbeat_mine', jsonb_build_object('job_id', :'job5', 'claim_token', :'tok5')) ->> 'status',
  'superseded', 'the released claim is gone');
select pg_temp.claim_mine() as claim_f \gset
select is(:'claim_f'::jsonb -> 'job' ->> 'attempts', '1', 'the next claim is attempt 1 again');
select is(pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', :'job5',
  'claim_token', :'claim_f'::jsonb -> 'job' ->> 'claim_token', 'release', false, 'error', 'x')) ->> 'status', 'failed',
  'release false is an ordinary failure');

-- ---------------------------------------------------------------------------------------------
-- Cancelled (3)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_a');
select tests.push(:'dev_a', jsonb_build_array(tests.change('items', :'p3', null, tests.hlc(20, :'dev_a'), 'delete')))
  as ignored \gset
select is(pg_temp.call('polish_heartbeat_mine', jsonb_build_object('job_id', :'claim_c'::jsonb -> 'job' ->> 'job_id',
  'claim_token', :'claim_c'::jsonb -> 'job' ->> 'claim_token')) ->> 'status', 'cancelled', 'a job of an item in Trash is cancelled for heartbeat');
select is(pg_temp.call('polish_complete_mine', jsonb_build_object('job_id', :'claim_c'::jsonb -> 'job' ->> 'job_id',
  'claim_token', :'claim_c'::jsonb -> 'job' ->> 'claim_token', 'input_key', 'x', 'asset', :'asset1'::jsonb))
  ->> 'status', 'cancelled', 'and for completion');
select is(pg_temp.call('polish_fail_mine', jsonb_build_object('job_id', :'claim_c'::jsonb -> 'job' ->> 'job_id',
  'claim_token', :'claim_c'::jsonb -> 'job' ->> 'claim_token', 'release', true)) ->> 'status', 'cancelled',
  'and for release');

-- ---------------------------------------------------------------------------------------------
-- Hosted cut-outs, WP-10.63: the raw cut-out as a second output (17)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_a');
select is(pg_temp.claim_mine() -> 'cutout', 'null'::jsonb, 'a reply with no job has cutout null');
select pg_temp.product(:'p6', :'c6', :'sha_c6', :'a', :'dev_a', 17);
select pg_temp.claim_mine() as claim_g \gset
select is(:'claim_g'::jsonb -> 'job' ->> 'item_id', :'p6', 'A claims p6');
select ok(:'claim_g'::jsonb ? 'cutout' and :'claim_g'::jsonb -> 'cutout' = 'null'::jsonb,
  'no cut-out is stored yet: the reply''s cutout is null');
select :'claim_g'::jsonb -> 'job' ->> 'job_id' as job6, :'claim_g'::jsonb -> 'job' ->> 'claim_token' as tok6,
       :'claim_g'::jsonb -> 'job' ->> 'input_key' as key6 \gset
select jsonb_build_object('job_id', :'job6', 'claim_token', :'tok6', 'input_key', :'key6') as call6,
       jsonb_build_object('id', :'cut6', 'sha256', :'sha_cut6', 'bytes', 30, 'mime', 'image/png', 'width', 900,
         'height', 1200) as cut6_obj,
       jsonb_build_object('id', :'pol6', 'sha256', :'sha_pol6', 'bytes', 40, 'mime', 'image/webp', 'width', 1024,
         'height', 1024) as pol6_obj \gset
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset', :'pol6_obj'::jsonb,
  'cutout', :'cut6_obj'::jsonb || '{"mime": "image/jpeg"}')) -> 'error' ->> 'field', 'cutout.mime',
  'a cut-out is PNG or WebP');
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset', :'pol6_obj'::jsonb,
  'cutout', :'cut6_obj'::jsonb || '{"width": 9000}')) -> 'error' ->> 'field', 'cutout.width',
  'of at most 8192 px a side');
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset', :'pol6_obj'::jsonb,
  'cutout', :'cut6_obj'::jsonb || jsonb_build_object('source_asset_id', :'c1'))) -> 'error' ->> 'field', 'cutout',
  'a cut-out cannot name its source (the server sets it)');
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset',
  :'pol6_obj'::jsonb || jsonb_build_object('source_asset_id', :'c1'), 'cutout', :'cut6_obj'::jsonb))
  -> 'error' ->> 'field', 'asset', 'nor can the polished image');
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset',
  :'pol6_obj'::jsonb || jsonb_build_object('id', :'cut6'), 'cutout', :'cut6_obj'::jsonb)) -> 'error' ->> 'field',
  'cutout.id', 'the two outputs need two ids');
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset', :'pol6_obj'::jsonb,
  'cutout', :'cut6_obj'::jsonb || jsonb_build_object('id', :'c6'))) -> 'error' ->> 'field', 'cutout.id',
  'a cut-out id that is an asset already (the cover) is refused');
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset',
  :'pol6_obj'::jsonb || jsonb_build_object('source_cutout_id', :'cut6'), 'cutout', :'cut6_obj'::jsonb))
  -> 'error' ->> 'field', 'source_cutout_id', 'a new cut-out and a stored one cannot both be named');
select tests.act_as_postgres();
select pg_temp.put_object('derived', :'a' || '/' || :'sha_pol6', 40);
select tests.act_as('pm_a');
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset', :'pol6_obj'::jsonb,
  'cutout', :'cut6_obj'::jsonb)) ->> 'status', 'invalid', 'without the cut-out''s object the completion is refused');
select tests.act_as_postgres();
select is((select count(*)::int from public.assets where item_id = :'p6' and role in ('cutout', 'polished')), 0,
  'refused completions wrote neither image');
select pg_temp.put_object('derived', :'a' || '/' || :'sha_cut6', 30);
select tests.act_as('pm_a');
select is(pg_temp.call('polish_complete_mine', :'call6'::jsonb || jsonb_build_object('asset', :'pol6_obj'::jsonb,
  'cutout', :'cut6_obj'::jsonb)) ->> 'status', 'done', 'with both objects the job completes');
select tests.act_as_postgres();
select results_eq(
  format('select role, acquisition, bucket, storage_path, state, mime, bytes::int, width, height, job_id, source_asset_id,
            edit_params from public.assets where id = %L', :'cut6'),
  format('values (%L::text, %L::text, %L::text, %L::text, %L::text, %L::text, 30, 900, 1200, %L::uuid, %L::uuid, %L::jsonb)',
    'cutout', 'worker', 'derived', :'a' || '/' || :'sha_cut6', 'uploaded', 'image/png', :'job6', :'c6',
    '{"run": 0, "model": "fal-birefnet-v2"}'),
  'the cut-out: role cutout, made from the cover, with run and model');
select results_eq(
  format('select role, source_asset_id, edit_params, job_id from public.assets where id = %L', :'pol6'),
  format('values (%L::text, %L::uuid, null::jsonb, %L::uuid)', 'polished', :'cut6', :'job6'),
  'the polished image is made from the cut-out');
select ok((select a.seq < b.seq from public.assets a, public.assets b where a.id = :'cut6' and b.id = :'pol6'),
  'the cut-out is written first');
select is((select polish_state from public.product_details where id = :'p6'), 'ready', 'polish_state is ready');

-- ---------------------------------------------------------------------------------------------
-- Reusing the stored cut-out (8)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_a');
select tests.push1(:'dev_a', tests.change('product_details', :'p6', '{"polish_params": {"padding_pct": 6}}',
  tests.hlc(30, :'dev_a'))) as ignored \gset
select pg_temp.claim_mine() as claim_h \gset
select is(:'claim_h'::jsonb -> 'job' -> 'params', '{"padding_pct": 6}'::jsonb, 'a padding change is a new job');
select is(:'claim_h'::jsonb -> 'cutout',
  jsonb_build_object('id', :'cut6', 'bucket', 'derived', 'storage_path', :'a' || '/' || :'sha_cut6',
    'sha256', :'sha_cut6', 'mime', 'image/png', 'width', 900, 'height', 1200),
  'its claim names the stored cut-out of the same cover and run');
select jsonb_build_object('job_id', :'claim_h'::jsonb -> 'job' ->> 'job_id',
  'claim_token', :'claim_h'::jsonb -> 'job' ->> 'claim_token', 'input_key', :'claim_h'::jsonb -> 'job' ->> 'input_key')
  as call7,
  jsonb_build_object('id', :'pol7', 'sha256', :'sha_pol7', 'bytes', 50, 'mime', 'image/png', 'width', 1024,
    'height', 1024) as pol7_obj \gset
select tests.act_as_postgres();
select pg_temp.put_object('derived', :'a' || '/' || :'sha_pol7', 50);
select tests.act_as('pm_a');
select is(pg_temp.call('polish_complete_mine', :'call7'::jsonb || jsonb_build_object('asset',
  :'pol7_obj'::jsonb || jsonb_build_object('source_cutout_id', :'c6'))) -> 'error' ->> 'field', 'source_cutout_id',
  'source_cutout_id must be the stored cut-out, not another asset of the item');
select is(pg_temp.call('polish_complete_mine', :'call7'::jsonb || jsonb_build_object('asset',
  :'pol7_obj'::jsonb || '{"source_cutout_id": "nope"}')) -> 'error' ->> 'field', 'source_cutout_id',
  'and a uuid');
select is(pg_temp.call('polish_complete_mine', :'call7'::jsonb || jsonb_build_object('asset',
  :'pol7_obj'::jsonb || jsonb_build_object('source_cutout_id', :'cut6'))) ->> 'status', 'done',
  'completing from the stored cut-out');
select tests.act_as_postgres();
select results_eq(
  format('select source_asset_id from public.assets where id = %L', :'pol7'),
  format('values (%L::uuid)', :'cut6'), 'writes a polished image made from it');
select is((select count(*)::int from public.assets where item_id = :'p6' and role = 'cutout'), 1,
  'and no second cut-out');
select tests.act_as('pm_a');
select tests.push1(:'dev_a', tests.change('product_details', :'p6', '{"polish_params": {"run": 1}}',
  tests.hlc(31, :'dev_a'))) as ignored \gset
select pg_temp.claim_mine() as claim_i \gset
select ok(:'claim_i'::jsonb -> 'job' -> 'params' ->> 'run' = '1' and :'claim_i'::jsonb -> 'cutout' = 'null'::jsonb,
  'Re-run bumps run: the claim names no stored cut-out, so the browser asks fal again');
select :'claim_i'::jsonb -> 'job' ->> 'job_id' as job8, :'claim_i'::jsonb -> 'job' ->> 'claim_token' as tok8 \gset

-- ---------------------------------------------------------------------------------------------
-- polish_cutout_begin_mine and polish_cutout_end_mine (14)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
-- Calls of earlier days do not count against today's cap.
insert into app_private.cutout_calls (id, user_id, job_id, at)
select gen_random_uuid(), :'a', :'job8', now() - interval '2 days' from generate_series(1, 400);
select tests.act_as('pm_b');
select is(pg_temp.call('polish_cutout_begin_mine', jsonb_build_object('job_id', :'job8', 'claim_token', :'tok8'))
  ->> 'status', 'invalid', 'B cannot begin a cut-out of A''s job, even with its token');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_cutout_begin_mine', jsonb_build_object('job_id', :'job8',
  'claim_token', gen_random_uuid())) ->> 'status', 'superseded', 'a stale claim cannot begin a cut-out');
select is(pg_temp.call('polish_cutout_begin_mine', jsonb_build_object('job_id', :'job_art', 'claim_token', :'tok8'))
  ->> 'status', 'invalid', 'nor can an archive job');
select pg_temp.call('polish_cutout_begin_mine', jsonb_build_object('job_id', :'job8', 'claim_token', :'tok8')) as begin1 \gset
select ok(:'begin1'::jsonb ->> 'status' = 'ok' and :'begin1'::jsonb ->> 'remaining' = '299'
  and :'begin1'::jsonb ->> 'call_id' ~ '^[0-9a-f-]{36}$',
  'the holder begins: a call id, and 299 of 300 left today');
select tests.act_as_postgres();
select results_eq(format('select user_id, job_id, outcome, ms from app_private.cutout_calls where id = %L',
    :'begin1'::jsonb ->> 'call_id'),
  format('values (%L::uuid, %L::uuid, null::text, null::int)', :'a', :'job8'),
  'the attempt is recorded before the call');
select tests.act_as('pm_b');
select is(pg_temp.call('polish_cutout_end_mine', jsonb_build_object('call_id', :'begin1'::jsonb ->> 'call_id',
  'outcome', 'ok', 'ms', 10)) ->> 'status', 'invalid', 'B cannot end A''s call');
select tests.act_as('pm_a');
select is(pg_temp.call('polish_cutout_end_mine', jsonb_build_object('call_id', :'begin1'::jsonb ->> 'call_id',
  'outcome', 'exploded', 'ms', 10)) ->> 'status', 'invalid', 'an unknown outcome is invalid');
select is(pg_temp.call('polish_cutout_end_mine', jsonb_build_object('call_id', :'begin1'::jsonb ->> 'call_id',
  'outcome', 'ok', 'ms', 4200, 'billable_units', 1.5)) ->> 'status', 'ok', 'the function records the outcome');
select is(pg_temp.call('polish_cutout_end_mine', jsonb_build_object('call_id', :'begin1'::jsonb ->> 'call_id',
  'outcome', 'failed', 'ms', 1)) ->> 'status', 'invalid', 'once');
select tests.act_as_postgres();
select results_eq(format('select outcome, ms, billable_units from app_private.cutout_calls where id = %L',
    :'begin1'::jsonb ->> 'call_id'),
  $$values ('ok'::text, 4200, 1.5::numeric)$$, 'with its time and billable units');
insert into app_private.cutout_calls (id, user_id, job_id, at)
select gen_random_uuid(), :'a', :'job8', now() from generate_series(1, 299);
select app_private.iso_utc(date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day')
  as tomorrow \gset
select tests.act_as('pm_a');
select pg_temp.call('polish_cutout_begin_mine', jsonb_build_object('job_id', :'job8', 'claim_token', :'tok8'))
  as begin2 \gset
select ok(:'begin2'::jsonb ->> 'status' = 'cap_reached' and :'begin2'::jsonb ->> 'retry_at' = :'tomorrow',
  'at 300 calls today the cap is reached until the next UTC day');
select tests.act_as_postgres();
select is((select count(*)::int from app_private.cutout_calls where user_id = :'a' and at >= date_trunc('day', now())),
  300, 'a refused begin records nothing');
select app_private.prune_cutout_calls(now() + interval '89 days') as ignored \gset
select is((select count(*)::int from app_private.cutout_calls where user_id = :'a'), 300,
  'prune_cutout_calls keeps 90 days: in 89 days the calls of two days ago are gone, today''s stay');
select app_private.prune_cutout_calls(now() + interval '91 days') as ignored \gset
select is((select count(*)::int from app_private.cutout_calls where user_id = :'a'), 0, 'and in 91 days they go too');

-- ---------------------------------------------------------------------------------------------
-- Cut-outs of a job in Trash (1)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pm_a');
select tests.push(:'dev_a', jsonb_build_array(tests.change('items', :'p6', null, tests.hlc(40, :'dev_a'), 'delete')))
  as ignored \gset
select is(pg_temp.call('polish_cutout_begin_mine', jsonb_build_object('job_id', :'job8', 'claim_token', :'tok8'))
  ->> 'status', 'cancelled', 'a job of an item in Trash cannot begin a cut-out');

select * from finish();
rollback;
