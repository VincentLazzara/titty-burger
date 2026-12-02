-- pgtap:jobs_gating (WP-0.5d, docs/dev-plan/03 Jobs, 02 §8): polish waits for the cover upload without using
-- attempts; asset_mark_uploaded checks the object and releases the job; a cover change supersedes; delete cancels
-- and restore reopens; a stale claim token or input_key is rejected; waiting 7 days fails; backoff and dead
-- letter; op rerun; archive and transcribe creation (also a bookmark made available for reading); the unsupported
-- outcome; asset_mark_uploaded after purge; a stored video transcribes its file (WP-10.60, 0044).
begin;
select plan(83);

select tests.create_user('jg_a') as a \gset
select gen_random_uuid() as dev1 \gset
select gen_random_uuid() as p1, gen_random_uuid() as p2, gen_random_uuid() as p3, gen_random_uuid() as p5,
       gen_random_uuid() as c1, gen_random_uuid() as c2, gen_random_uuid() as c3, gen_random_uuid() as c4,
       gen_random_uuid() as c5, gen_random_uuid() as art1, gen_random_uuid() as art2, gen_random_uuid() as snap2,
       gen_random_uuid() as vid1, gen_random_uuid() as pol1, gen_random_uuid() as ccid_rerun,
       gen_random_uuid() as bm1, gen_random_uuid() as vid2, gen_random_uuid() as vorig2, gen_random_uuid() as vid3,
       gen_random_uuid() as vorig3, gen_random_uuid() as vid4, gen_random_uuid() as vorig4, gen_random_uuid() as vid5,
       gen_random_uuid() as vorig5 \gset
select encode(sha256('jg-c1'::bytea), 'hex') as sha_c1, encode(sha256('jg-c2'::bytea), 'hex') as sha_c2,
       encode(sha256('jg-c3'::bytea), 'hex') as sha_c3, encode(sha256('jg-c4'::bytea), 'hex') as sha_c4,
       encode(sha256('jg-c5'::bytea), 'hex') as sha_c5, encode(sha256('jg-snap'::bytea), 'hex') as sha_snap,
       encode(sha256('jg-pol'::bytea), 'hex') as sha_pol, encode(sha256('jg-v2'::bytea), 'hex') as sha_v2,
       encode(sha256('jg-v3'::bytea), 'hex') as sha_v3, encode(sha256('jg-v4'::bytea), 'hex') as sha_v4,
       encode(sha256('jg-v5'::bytea), 'hex') as sha_v5 \gset

-- An asset row for item p_item: original (cover) or snapshot, pending upload, 10 bytes.
create function pg_temp.asset(p_id uuid, p_item uuid, p_sha text, p_role text, p_uid uuid, p_device uuid) returns jsonb
language sql
as $$
  select jsonb_build_object('item_id', p_item, 'role', p_role, 'acquisition', 'page_local', 'mime', 'image/jpeg',
    'bytes', 10, 'sha256', p_sha, 'bucket', 'originals', 'storage_path', p_uid || '/' || p_sha,
    'state', 'pending_upload', 'origin_device_id', p_device)
$$;
-- Storage object as the Storage API records it (run as postgres).
create function pg_temp.put_object(p_bucket text, p_path text, p_size bigint) returns void
language sql
as $$
  insert into storage.objects (bucket_id, name, metadata) values (p_bucket, p_path, jsonb_build_object('size', p_size))
$$;
create function pg_temp.job(p_item uuid, p_kind text default 'polish') returns app_private.jobs
language sql
as $$
  select * from app_private.jobs where item_id = p_item and kind = p_kind
  order by (state in ('waiting_for_input', 'queued', 'running')) desc, updated_at desc, created_at desc limit 1
$$;
create function pg_temp.mark(p_asset uuid) returns jsonb
language sql
as $$
  select public.asset_mark_uploaded(jsonb_build_object('protocol_version', 1, 'asset_id', p_asset))
$$;
-- Claims from the shared queue until p_job is claimed (other users' jobs can sit ahead of it in the local stack's
-- queue; their claims roll back with the test), or null when it is not there to claim.
create function pg_temp.claim(p_queue text, p_job uuid) returns jsonb
language plpgsql
as $$
declare
  v_claims jsonb;
  v_found jsonb;
begin
  for i in 1 .. 40 loop
    v_claims := public.job_claim(jsonb_build_object('queue', p_queue, 'max', 50)) -> 'jobs';
    select j into v_found from jsonb_array_elements(v_claims) j where j ->> 'job_id' = p_job::text;
    exit when v_found is not null or jsonb_array_length(v_claims) = 0;
  end loop;
  return v_found;
end;
$$;
-- The claimed jobs of p_user only: other users' jobs can sit in the queue of the shared local stack.
-- Claims every visible message (their claims roll back with the test) and keeps p_user's.
create function pg_temp.own_claims(p_queue text, p_user uuid) returns jsonb
language plpgsql
as $$
declare
  v_claims jsonb;
  v_own jsonb := '[]';
begin
  for i in 1 .. 40 loop
    v_claims := public.job_claim(jsonb_build_object('queue', p_queue, 'max', 50)) -> 'jobs';
    exit when jsonb_array_length(v_claims) = 0;
    select v_own || coalesce(jsonb_agg(j), '[]'::jsonb) into v_own
    from jsonb_array_elements(v_claims) j where j ->> 'user_id' = p_user::text;
  end loop;
  return v_own;
end;
$$;
-- Makes the job's message visible (time passed), claims it and fails it as retryable. Returns status and backoff.
create function pg_temp.claim_and_fail(p_job uuid) returns text
language plpgsql
as $$
declare
  v_claim jsonb;
  v_res jsonb;
begin
  perform pgmq.set_vt('polish', (select msg_id from app_private.jobs where id = p_job), 0);
  v_claim := pg_temp.claim('polish', p_job);
  v_res := public.job_fail(jsonb_build_object('job_id', p_job, 'claim_token', v_claim ->> 'claim_token',
    'error', 'processing error', 'retryable', true));
  return (v_res ->> 'status') || case when v_res ->> 'status' = 'queued'
    then ' ' || ((select next_attempt_at from app_private.jobs where id = p_job) - now())::text else '' end;
end;
$$;
grant execute on function pg_temp.asset(uuid, uuid, text, text, uuid, uuid), pg_temp.mark(uuid) to authenticated;
grant execute on function pg_temp.claim(text, uuid), pg_temp.own_claims(text, uuid) to service_role;

select tests.act_as('jg_a');
select tests.register_device(:'dev1', 'mac') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Polish waits for the cover upload
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'p1', '{"type": "product", "captured_by": "extension", "title": "Walnut table"}',
    tests.hlc(1, :'dev1')),
  tests.change('assets', :'c1', pg_temp.asset(:'c1', :'p1', :'sha_c1', 'original', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('product_details', :'p1', '{"price": 300}', tests.hlc(1, :'dev1')),
  tests.change('items', :'p1', jsonb_build_object('cover_asset_id', :'c1'), tests.hlc(2, :'dev1')))) as ignored \gset

select tests.act_as_postgres();
select results_eq(format('select state, attempts, input_asset_id from pg_temp.job(%L)', :'p1'),
  format('values (%L::text, 0, %L::uuid)', 'waiting_for_input', :'c1'),
  'a product with a cover gets a polish job waiting for the cover, with no attempt used');
select is((pg_temp.job(:'p1')).input_key,
  'asset:' || :'c1' || ':params:' || encode(extensions.digest('{}', 'sha1'), 'hex'),
  'the input_key names the cover and the polish params');
select is((select polish_state from public.product_details where id = :'p1'), 'waiting_for_input',
  'polish_state shows the wait');
select tests.act_as_service_role();
select is(jsonb_array_length(pg_temp.own_claims('polish', :'a')), 0,
  'job_claim finds nothing while the job waits');
select tests.act_as_postgres();
select is((pg_temp.job(:'p1')).attempts, 0, 'waiting uses no attempts');

-- ---------------------------------------------------------------------------------------------
-- asset_mark_uploaded
-- ---------------------------------------------------------------------------------------------

select tests.act_as('jg_a');
select is(pg_temp.mark(:'c1') ->> 'status', 'object_missing', 'nothing is marked uploaded without the object');
select tests.act_as_postgres();
select pg_temp.put_object('originals', :'a' || '/' || :'sha_c1', 9);
select tests.act_as('jg_a');
select is(pg_temp.mark(:'c1') ->> 'status', 'size_mismatch', 'an object with another size is refused');
select is(pg_temp.mark(:'c1') -> 'actual_bytes', '9'::jsonb, 'size_mismatch reports actual_bytes as an integer');
select is((select state from public.assets where id = :'c1'), 'pending_upload', 'the asset is still pending');
select tests.act_as_postgres();
update storage.objects set metadata = '{"size": 10}' where name = :'a' || '/' || :'sha_c1';
select tests.act_as('jg_a');
select pg_temp.mark(:'c1') as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'asset_mark_uploaded accepts the object with the expected size');
select is(:'r'::jsonb -> 'asset' ->> 'state', 'uploaded', 'the asset is uploaded');
select is((select polish_state from public.product_details where id = :'p1'), 'pending', 'polish_state is pending');
select is(pg_temp.mark(:'c1') ->> 'seq', :'r'::jsonb ->> 'seq', 'marking again changes nothing');
select is(pg_temp.mark(gen_random_uuid()) ->> 'status', 'forbidden_reference', 'an unknown asset id is refused');
select tests.act_as_postgres();
select results_eq(format('select state, attempts, msg_id is not null from pg_temp.job(%L)', :'p1'),
  $$values ('queued'::text, 0, true)$$, 'the upload releases the job to the polish queue');

-- ---------------------------------------------------------------------------------------------
-- Claim; a cover change supersedes
-- ---------------------------------------------------------------------------------------------

select (pg_temp.job(:'p1')).id as job_p1 \gset
select tests.act_as_service_role();
select pg_temp.claim('polish', :'job_p1') as claim1 \gset
select ok((:'claim1'::jsonb ->> 'claim_token') is not null and (:'claim1'::jsonb ->> 'attempts')::int = 1,
  'job_claim returns a claim token and counts the attempt');
select is(:'claim1'::jsonb -> 'inputs' -> 'assets' -> 0 ->> 'path', :'a' || '/' || :'sha_c1',
  'the claim lists the cover bucket and path');

select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('assets', :'c2', pg_temp.asset(:'c2', :'p1', :'sha_c2', 'original', :'a', :'dev1'), tests.hlc(3, :'dev1')),
  tests.change('items', :'p1', jsonb_build_object('cover_asset_id', :'c2'), tests.hlc(4, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select is((select state from app_private.jobs where id = (:'claim1'::jsonb ->> 'job_id')::uuid), 'superseded',
  'a cover change supersedes the running job');
select results_eq(format('select state, input_asset_id from pg_temp.job(%L)', :'p1'),
  format('values (%L::text, %L::uuid)', 'waiting_for_input', :'c2'), 'a new job waits for the new cover');
select is((select polish_state from public.product_details where id = :'p1'), 'waiting_for_input',
  'polish_state follows the new job');
select tests.act_as_service_role();
select is(public.job_complete(jsonb_build_object('job_id', :'claim1'::jsonb ->> 'job_id',
  'claim_token', :'claim1'::jsonb ->> 'claim_token', 'input_key', :'claim1'::jsonb ->> 'input_key',
  'outputs', '[]'::jsonb)) ->> 'status', 'superseded', 'the result for the old cover is rejected');

-- ---------------------------------------------------------------------------------------------
-- Stale token and input_key; reclaim after a worker dies
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select pg_temp.put_object('originals', :'a' || '/' || :'sha_c2', 10);
select tests.act_as('jg_a');
select pg_temp.mark(:'c2') as ignored \gset
select tests.act_as_postgres();
select pgmq.set_vt('polish', msg_id, 0) as ignored from app_private.jobs where id = :'job_p1' \gset
select tests.act_as_service_role();
select pg_temp.own_claims('polish', :'a') as claims \gset
select is(jsonb_array_length(:'claims'::jsonb), 1, 'job_claim skips the superseded job and claims the new one');
select tests.act_as_postgres();
select ok(not exists (select 1 from pgmq.q_polish q join app_private.jobs j on j.msg_id = q.msg_id
                      where j.id = :'job_p1'), 'the superseded job''s message is deleted');
select :'claims'::jsonb -> 0 as t1 \gset
select tests.act_as_postgres();
select pgmq.set_vt('polish', (pg_temp.job(:'p1')).msg_id, 0) as ignored \gset
select tests.act_as_service_role();
select pg_temp.claim('polish', (:'t1'::jsonb ->> 'job_id')::uuid) as t2 \gset
select ok(:'t2'::jsonb ->> 'claim_token' <> :'t1'::jsonb ->> 'claim_token' and (:'t2'::jsonb ->> 'attempts')::int = 2,
  'after the visibility timeout the job is reclaimed with a new token');
select is(public.job_complete(jsonb_build_object('job_id', :'t1'::jsonb ->> 'job_id',
  'claim_token', :'t1'::jsonb ->> 'claim_token', 'input_key', :'t1'::jsonb ->> 'input_key')) ->> 'status',
  'superseded', 'a late job_complete with the old token is rejected');
select is(public.job_complete(jsonb_build_object('job_id', :'t2'::jsonb ->> 'job_id',
  'claim_token', :'t2'::jsonb ->> 'claim_token', 'input_key', 'asset:other')) ->> 'status',
  'superseded', 'a job_complete with another input_key is rejected');
select is(public.job_heartbeat(jsonb_build_object('job_id', :'t1'::jsonb ->> 'job_id',
  'claim_token', :'t1'::jsonb ->> 'claim_token')) ->> 'status', 'superseded', 'a heartbeat with the old token is rejected');
select is(public.job_heartbeat(jsonb_build_object('job_id', :'t2'::jsonb ->> 'job_id',
  'claim_token', :'t2'::jsonb ->> 'claim_token', 'vt_seconds', 120)) ->> 'status', 'ok', 'the current claim heartbeats');

-- ---------------------------------------------------------------------------------------------
-- job_complete
-- ---------------------------------------------------------------------------------------------

select tests.act_as_service_role();
select is(public.job_complete(jsonb_build_object('job_id', :'t2'::jsonb ->> 'job_id',
  'claim_token', :'t2'::jsonb ->> 'claim_token', 'input_key', :'t2'::jsonb ->> 'input_key',
  'outputs', jsonb_build_array(jsonb_build_object('entity', 'assets', 'id', :'pol1', 'fields', jsonb_build_object(
    'role', 'polished', 'mime', 'image/png', 'bytes', 20, 'sha256', :'sha_pol'))))) ->> 'status', 'invalid',
  'an output asset without its object is invalid');
select tests.act_as_postgres();
select pg_temp.put_object('derived', :'a' || '/' || :'sha_pol', 20);
select tests.act_as_service_role();
select is(public.job_complete(jsonb_build_object('job_id', :'t2'::jsonb ->> 'job_id',
  'claim_token', :'t2'::jsonb ->> 'claim_token', 'input_key', :'t2'::jsonb ->> 'input_key',
  'outputs', jsonb_build_array(jsonb_build_object('entity', 'item_tags', 'fields', '{"tag": "x"}'::jsonb)))) -> 'error' ->> 'index',
  '0', 'an output a polish job may not write is invalid');
select public.job_complete(jsonb_build_object('job_id', :'t2'::jsonb ->> 'job_id',
  'claim_token', :'t2'::jsonb ->> 'claim_token', 'input_key', :'t2'::jsonb ->> 'input_key',
  'outputs', jsonb_build_array(jsonb_build_object('entity', 'assets', 'id', :'pol1', 'fields', jsonb_build_object(
    'role', 'polished', 'mime', 'image/png', 'bytes', 20, 'sha256', :'sha_pol', 'width', 800, 'height', 800))))) as r \gset
select is(:'r'::jsonb ->> 'status', 'done', 'job_complete with the current token and input_key is done');
select tests.act_as('jg_a');
select results_eq(format('select state, acquisition, item_id, bucket from public.assets where id = %L', :'pol1'),
  format('values (%L::text, %L::text, %L::uuid, %L::text)', 'uploaded', 'worker', :'p1', 'derived'),
  'the polished asset is recorded as uploaded worker output of the item');
select is((select polish_state from public.product_details where id = :'p1'), 'ready', 'polish_state is ready');
select tests.act_as_postgres();
select is((select job_id from public.assets where id = :'pol1'), (:'t2'::jsonb ->> 'job_id')::uuid,
  'the output asset names its job');
select is((select actor from app_private.change_log where user_id = :'a' and entity_id = :'pol1'), 'worker',
  'outputs are written as actor worker');
select ok(exists (select 1 from pgmq.a_polish a join app_private.jobs j on j.msg_id = a.msg_id
                  where j.id = (:'t2'::jsonb ->> 'job_id')::uuid), 'the message is archived');
select tests.act_as_service_role();
select is(public.job_complete(jsonb_build_object('job_id', :'t2'::jsonb ->> 'job_id',
  'claim_token', :'t2'::jsonb ->> 'claim_token', 'input_key', :'t2'::jsonb ->> 'input_key')) ->> 'status', 'done',
  'a repeated job_complete with the same token answers done');

-- ---------------------------------------------------------------------------------------------
-- Op rerun
-- ---------------------------------------------------------------------------------------------

select tests.act_as('jg_a');
select jsonb_build_object('client_change_id', :'ccid_rerun', 'entity', 'jobs', 'op', 'rerun', 'item_id', :'p1',
  'kind', 'polish') as rerun \gset
select is(tests.push1(:'dev1', :'rerun'::jsonb) ->> 'status', 'applied', 'rerun of a done job is applied');
select is((select polish_state from public.product_details where id = :'p1'), 'pending', 'polish_state is pending again');
select is(tests.push1(:'dev1', :'rerun'::jsonb) ->> 'status', 'already_applied', 'a replayed rerun is already_applied');
select tests.act_as_postgres();
select results_eq(format('select id, state, attempts from pg_temp.job(%L)', :'p1'),
  format('values (%L::uuid, %L::text, 0)', :'t2'::jsonb ->> 'job_id', 'queued'),
  'rerun opens the job for the current input again with no attempts');
select tests.act_as('jg_a');
select seq as p1_seq from public.items where id = :'p1' \gset
select is(tests.push1(:'dev1', :'rerun'::jsonb || jsonb_build_object('client_change_id', gen_random_uuid())) ->> 'seq',
  :'p1_seq', 'rerun of a queued job changes nothing');
select is(tests.push1(:'dev1', jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', 'jobs', 'op', 'rerun',
  'item_id', :'p1', 'kind', 'transcribe')) ->> 'field', 'kind', 'rerun of a kind the item has no input for is invalid');

-- ---------------------------------------------------------------------------------------------
-- Backoff and dead letter
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select (pg_temp.job(:'p1')).id as job1 \gset
select is(pg_temp.claim_and_fail(:'job1'), 'queued 00:01:00', 'the first retryable failure waits 1 minute');
select ok((select q.vt > clock_timestamp() + interval '50 seconds' from pgmq.q_polish q
           join app_private.jobs j on j.msg_id = q.msg_id where j.id = :'job1'), 'the message stays hidden for the backoff');
select is(jsonb_array_length(pg_temp.own_claims('polish', :'a')), 0,
  'job_claim finds nothing during the backoff');
select is(
  array[pg_temp.claim_and_fail(:'job1'), pg_temp.claim_and_fail(:'job1'), pg_temp.claim_and_fail(:'job1'),
        pg_temp.claim_and_fail(:'job1')],
  array['queued 00:05:00', 'queued 00:30:00', 'queued 02:00:00', 'failed'],
  'backoff is 5 min, 30 min, 2 h; the fifth attempt fails');
select results_eq(format('select state, attempts, last_error from app_private.jobs where id = %L', :'job1'),
  $$values ('failed'::text, 5, 'processing error'::text)$$, 'the job is failed after max_attempts');
select ok(exists (select 1 from pgmq.a_polish a join app_private.jobs j on j.msg_id = a.msg_id where j.id = :'job1'),
  'its message is in the queue archive (dead letter)');
select is((select polish_state from public.product_details where id = :'p1'), 'failed', 'polish_state is failed');

-- ---------------------------------------------------------------------------------------------
-- Delete cancels; restore reopens
-- ---------------------------------------------------------------------------------------------

select pg_temp.put_object('originals', :'a' || '/' || :'sha_c3', 10);
select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'p2', '{"type": "auction", "captured_by": "extension"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'c3', pg_temp.asset(:'c3', :'p2', :'sha_c3', 'original', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('items', :'p2', jsonb_build_object('cover_asset_id', :'c3'), tests.hlc(2, :'dev1')))) as ignored \gset
select pg_temp.mark(:'c3') as ignored \gset
select tests.act_as_postgres();
select pg_temp.claim('polish', (pg_temp.job(:'p2')).id) as t3 \gset
select tests.act_as('jg_a');
select tests.push1(:'dev1', tests.change('items', :'p2', null, tests.hlc(3, :'dev1'), 'delete')) as ignored \gset
select tests.act_as_postgres();
select is((pg_temp.job(:'p2')).state, 'cancelled', 'deleting the item cancels its running job');
select is(public.job_complete(jsonb_build_object('job_id', :'t3'::jsonb ->> 'job_id',
  'claim_token', :'t3'::jsonb ->> 'claim_token', 'input_key', :'t3'::jsonb ->> 'input_key')) ->> 'status',
  'cancelled', 'job_complete for a deleted item answers cancelled');
select is(public.job_fail(jsonb_build_object('job_id', :'t3'::jsonb ->> 'job_id',
  'claim_token', :'t3'::jsonb ->> 'claim_token', 'error', 'x', 'retryable', true)) ->> 'status',
  'cancelled', 'job_fail for a deleted item answers cancelled');
select tests.act_as('jg_a');
select tests.push1(:'dev1', tests.change('items', :'p2', null, tests.hlc(4, :'dev1'), 'restore')) as ignored \gset
select tests.act_as_postgres();
select results_eq(format('select state, attempts from pg_temp.job(%L)', :'p2'), $$values ('queued'::text, 0)$$,
  'restoring the item reopens its cancelled job');

-- ---------------------------------------------------------------------------------------------
-- Waiting 7 days fails
-- ---------------------------------------------------------------------------------------------

select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'p3', '{"type": "product", "captured_by": "extension"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'c4', pg_temp.asset(:'c4', :'p3', :'sha_c4', 'original', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('product_details', :'p3', '{}', tests.hlc(1, :'dev1')),
  tests.change('items', :'p3', jsonb_build_object('cover_asset_id', :'c4'), tests.hlc(2, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select is(app_private.expire_waiting_jobs_user(:'a', now() + interval '6 days'), 0, 'a job waiting 6 days keeps waiting');
call app_private.expire_waiting_jobs(now() + interval '7 days 1 minute', false);
select results_eq(format('select state, last_error from pg_temp.job(%L)', :'p3'),
  $$values ('failed'::text, 'The source image never finished uploading.'::text)$$, 'a job waiting 7 days fails');
select is((select polish_state from public.product_details where id = :'p3'), 'failed', 'its polish_state is failed');

select tests.act_as('jg_a');
select tests.push1(:'dev1', tests.change('items', :'p3', null, null, 'purge')) as ignored \gset
select pg_temp.mark(:'c4') as r \gset
select is(:'r'::jsonb ->> 'status', 'target_deleted', 'marking an asset of a purged item answers target_deleted');
select tests.act_as_postgres();
select is((:'r'::jsonb ->> 'purged_at')::timestamptz,
  (select date_trunc('milliseconds', purged_at) from public.items where id = :'p3'),
  'target_deleted carries the item''s purged_at');

-- ---------------------------------------------------------------------------------------------
-- use_original
-- ---------------------------------------------------------------------------------------------

select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'p5', '{"type": "product", "captured_by": "extension"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'c5', pg_temp.asset(:'c5', :'p5', :'sha_c5', 'original', :'a', :'dev1'), tests.hlc(1, :'dev1')),
  tests.change('product_details', :'p5', '{"polish_params": {"use_original": true}}', tests.hlc(1, :'dev1')),
  tests.change('items', :'p5', jsonb_build_object('cover_asset_id', :'c5'), tests.hlc(2, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select is((pg_temp.job(:'p5')).id, null::uuid, 'use_original: no polish job');
select tests.act_as('jg_a');
select tests.push1(:'dev1', tests.change('product_details', :'p5', '{"polish_params": {"use_original": null}}',
  tests.hlc(3, :'dev1'))) as ignored \gset
select tests.act_as_postgres();
select is((pg_temp.job(:'p5')).state, 'waiting_for_input', 'clearing use_original starts the polish job');
select tests.act_as('jg_a');
select tests.push1(:'dev1', tests.change('product_details', :'p5', '{"polish_params": {"use_original": true}}',
  tests.hlc(4, :'dev1'))) as ignored \gset
select tests.act_as_postgres();
select results_eq(
  format('select j.state, d.polish_state from pg_temp.job(%L) j, public.product_details d where d.id = %L', :'p5', :'p5'),
  $$values ('superseded'::text, 'none'::text)$$, 'setting use_original again supersedes the job; polish_state is none');

-- ---------------------------------------------------------------------------------------------
-- Archive and transcribe
-- ---------------------------------------------------------------------------------------------

select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'art1', '{"type": "article", "captured_by": "share", "source_url": "https://news.example/a1"}',
    tests.hlc(1, :'dev1')),
  tests.change('reading_content', :'art1', '{"state": "link_saved"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'art2', '{"type": "article", "captured_by": "extension", "source_url": "https://news.example/a2"}',
    tests.hlc(1, :'dev1')),
  tests.change('assets', :'snap2', pg_temp.asset(:'snap2', :'art2', :'sha_snap', 'snapshot', :'a', :'dev1'),
    tests.hlc(1, :'dev1')),
  tests.change('items', :'vid1', '{"type": "video", "captured_by": "share", "source_url": "https://video.example/v1"}',
    tests.hlc(1, :'dev1')),
  tests.change('transcripts', :'vid1', '{"state": "queued"}', tests.hlc(1, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select results_eq(format('select state, input_key from pg_temp.job(%L, %L)', :'art1', 'archive'),
  $$values ('queued'::text, 'url:https://news.example/a1'::text)$$,
  'an article without a snapshot gets a queued server-fetch archive job');
select is((select state from public.reading_content where id = :'art1'), 'preparing', 'its reading state is preparing');
select is(
  array(select state || ' ' || input_key from app_private.jobs where item_id = :'art2' order by input_key),
  array['waiting_for_input asset:' || :'snap2', 'superseded url:https://news.example/a2'],
  'a snapshot in the same push replaces the server fetch with a job that waits for the snapshot');

select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'bm1', '{"type": "bookmark", "captured_by": "extension", "source_url": "https://news.example/b1"}',
    tests.hlc(1, :'dev1')),
  tests.change('reading_content', :'bm1', '{"state": "link_saved"}', tests.hlc(1, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select results_eq(format('select state, input_key from pg_temp.job(%L, %L)', :'bm1', 'archive'),
  $$values ('queued'::text, 'url:https://news.example/b1'::text)$$,
  '"Make available for reading" on a bookmark gets a queued server-fetch archive job');
select is((select state from public.reading_content where id = :'bm1'), 'preparing',
  'the bookmark''s reading state is preparing');
select tests.act_as('jg_a');
select tests.push1(:'dev1', tests.change('items', :'bm1', null, tests.hlc(2, :'dev1'), 'delete')) as ignored \gset
select tests.act_as_postgres();
select is((pg_temp.job(:'bm1', 'archive')).state, 'cancelled', 'deleting the bookmark cancels its archive job');
select tests.act_as('jg_a');
select tests.push1(:'dev1', tests.change('items', :'bm1', null, tests.hlc(3, :'dev1'), 'restore')) as ignored \gset
select tests.act_as_postgres();
select is((pg_temp.job(:'bm1', 'archive')).state, 'queued', 'restoring the bookmark reopens its archive job');

select results_eq(format('select state, input_key from pg_temp.job(%L, %L)', :'vid1', 'transcribe'),
  $$values ('queued'::text, 'url:https://video.example/v1'::text)$$, 'a video gets a queued transcribe job');
select pg_temp.claim('transcribe', (pg_temp.job(:'vid1', 'transcribe')).id) as t4 \gset
select is(public.job_fail(jsonb_build_object('job_id', :'t4'::jsonb ->> 'job_id',
  'claim_token', :'t4'::jsonb ->> 'claim_token', 'error', 'Sign-in required', 'retryable', true,
  'outcome', 'unsupported')) ->> 'status', 'failed', 'the unsupported outcome fails the job at once');
select tests.act_as('jg_a');
select tests.push1(:'dev1', tests.change('items', :'vid1', '{"title": "Talk"}', tests.hlc(2, :'dev1'))) as ignored \gset
select results_eq(format('select state, error from public.transcripts where id = %L', :'vid1'),
  $$values ('unsupported'::text, 'Sign-in required'::text)$$,
  'the transcript state is unsupported with the reason, also after a later edit');

-- ---------------------------------------------------------------------------------------------
-- A stored video (WP-10.60, 0044): transcribe from its original, not the page URL
-- ---------------------------------------------------------------------------------------------

select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'vid2', '{"type": "video", "captured_by": "extension", "source_url": "https://clips.example/v2"}',
    tests.hlc(1, :'dev1')),
  tests.change('assets', :'vorig2', pg_temp.asset(:'vorig2', :'vid2', :'sha_v2', 'original', :'a', :'dev1')
    || '{"mime": "video/mp4"}', tests.hlc(1, :'dev1')),
  tests.change('transcripts', :'vid2', '{"state": "queued"}', tests.hlc(1, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select is(
  array(select state || ' ' || input_key from app_private.jobs where item_id = :'vid2' and kind = 'transcribe'
        order by input_key),
  array['waiting_for_input asset:' || :'vorig2', 'superseded url:https://clips.example/v2'],
  'a stored original replaces the URL transcribe job with one that waits for the file');
select is((pg_temp.job(:'vid2', 'transcribe')).input_asset_id, :'vorig2'::uuid, 'the job waits for the original');
select is((select state from public.transcripts where id = :'vid2'), 'queued', 'the transcript is queued meanwhile');
select pg_temp.put_object('originals', :'a' || '/' || :'sha_v2', 10);
select tests.act_as('jg_a');
select is(pg_temp.mark(:'vorig2') ->> 'status', 'applied', 'the original is uploaded');
select tests.act_as_postgres();
select is((pg_temp.job(:'vid2', 'transcribe')).state, 'queued', 'the upload queues the transcribe job');
select pg_temp.claim('transcribe', (pg_temp.job(:'vid2', 'transcribe')).id) as t5 \gset
select results_eq(
  format('select a ->> ''asset_id'', a ->> ''role'', a ->> ''mime'' from jsonb_array_elements(%L::jsonb -> ''inputs'' -> ''assets'') a',
    :'t5'),
  format('values (%L, ''original'', ''video/mp4'')', :'vorig2'), 'the claim hands the worker the stored file');

-- A video dropped into the web library has no source URL: its only transcribe input is the file. An original
-- pushed as failed, or one that is not audio or video, leaves the URL job (today's behaviour).
select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'vid3', '{"type": "video", "captured_by": "web", "title": "talk.webm"}', tests.hlc(1, :'dev1')),
  tests.change('assets', :'vorig3', pg_temp.asset(:'vorig3', :'vid3', :'sha_v3', 'original', :'a', :'dev1')
    || '{"mime": "video/webm"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'vid4', '{"type": "video", "captured_by": "extension", "source_url": "https://clips.example/v4"}',
    tests.hlc(1, :'dev1')),
  tests.change('assets', :'vorig4', pg_temp.asset(:'vorig4', :'vid4', :'sha_v4', 'original', :'a', :'dev1'),
    tests.hlc(1, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select is(
  array(select state || ' ' || input_key from app_private.jobs where item_id in (:'vid3', :'vid4') and kind = 'transcribe'
        order by item_id = :'vid4', input_key),
  array['waiting_for_input asset:' || :'vorig3', 'queued url:https://clips.example/v4'],
  'a dropped video waits for its file; an image original on a video keeps the URL job');

-- A deleted original is no longer the input (assets have no client delete; the server sets deleted_at). The next
-- change of the item brings the job in line: back to the URL job, or no job without a source URL.
select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'vid5', '{"type": "video", "captured_by": "extension", "source_url": "https://clips.example/v5"}',
    tests.hlc(1, :'dev1')),
  tests.change('assets', :'vorig5', pg_temp.asset(:'vorig5', :'vid5', :'sha_v5', 'original', :'a', :'dev1')
    || '{"mime": "video/mp4"}', tests.hlc(1, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
update public.assets set deleted_at = now() where id in (:'vorig3', :'vorig5');
select tests.act_as('jg_a');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'vid5', '{"title": "Clip five"}', tests.hlc(2, :'dev1')),
  tests.change('items', :'vid3', '{"title": "Talk"}', tests.hlc(2, :'dev1')))) as ignored \gset
select tests.act_as_postgres();
select is(
  array(select state || ' ' || input_key from app_private.jobs where item_id = :'vid5' and kind = 'transcribe'
        order by input_key),
  array['superseded asset:' || :'vorig5', 'queued url:https://clips.example/v5'],
  'deleting the stored original falls back to the URL transcribe job');
select is(
  array(select state from app_private.jobs where item_id = :'vid3' and kind = 'transcribe'),
  array['superseded'], 'a dropped video whose original is deleted has no transcribe job left');

-- ---------------------------------------------------------------------------------------------
-- queue_depths
-- ---------------------------------------------------------------------------------------------

select tests.act_as_service_role();
select public.queue_depths('{}') as depths \gset
select is(
  array(select q ->> 'queue' from jsonb_array_elements(:'depths'::jsonb -> 'queues') q),
  array['archive', 'maintenance', 'polish', 'transcribe'], 'queue_depths lists the four queues');
select ok((:'depths'::jsonb -> 'jobs' -> 'polish' ->> 'failed')::int >= 2, 'queue_depths counts jobs by kind and state');

select * from finish();
rollback;
