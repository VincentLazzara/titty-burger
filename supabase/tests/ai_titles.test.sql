-- pgtap:ai_titles (WP-10.38, ADR-0019): AI titles for saved images, snips, products and auction items.
-- A sweep (cron saver-ai-titles) opens one `title` job per new item (input_key 'title:v1', queue title); the
-- Edge Function assistant-title claims them with job_claim and answers through ai_title_complete or
-- ai_title_fail. The result lives in item_attributes.ai_* (server-written; clients cannot write them), apart
-- from items.title, which is never changed (the original text stays). Undo is the user's own map key
-- user_overrides.ai_title = false. job_claim defers (no attempt counted) a job whose image is still uploading,
-- and every job of a user over the daily cap until the next UTC day. ai_titles_backfill opens jobs for older
-- items, bounded and resumable.
begin;
select plan(57);

select tests.create_user('ait_a') as a \gset
select tests.create_user('ait_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as img1, gen_random_uuid() as prod1, gen_random_uuid() as note1,
       gen_random_uuid() as img2, gen_random_uuid() as img_b, gen_random_uuid() as old1, gen_random_uuid() as old2,
       gen_random_uuid() as o1, gen_random_uuid() as t1, gen_random_uuid() as t2, gen_random_uuid() as ready1,
       gen_random_uuid() as ready2, gen_random_uuid() as img_b2 \gset
select encode(sha256('ait-o1'::bytea), 'hex') as sha_o1, encode(sha256('ait-t1'::bytea), 'hex') as sha_t1,
       encode(sha256('ait-t2'::bytea), 'hex') as sha_t2 \gset
select 'caf2421abbea00f89e0eba367fd0caf2421abbea00f89e0eba367fd0caf24210.jpg' as img1_title \gset

\set fns '{public.ai_title_complete(jsonb),public.ai_title_fail(jsonb),public.ai_titles_backfill(jsonb)}'

create function pg_temp.asset(p_item uuid, p_role text, p_sha text, p_uid uuid, p_device uuid) returns jsonb
language sql
as $$
  select jsonb_build_object('item_id', p_item, 'role', p_role, 'acquisition', 'page_local', 'mime', 'image/jpeg',
    'bytes', 10, 'sha256', p_sha, 'bucket', case when p_role = 'thumbnail' then 'derived' else 'originals' end,
    'storage_path', p_uid || '/' || p_sha, 'state', 'pending_upload', 'origin_device_id', p_device)
$$;
create function pg_temp.uploaded(p_asset uuid, p_bucket text, p_path text) returns jsonb
language plpgsql
as $$
declare
  v_uid uuid := (select user_id from public.assets where id = p_asset);
begin
  perform tests.act_as_postgres();
  insert into storage.objects (bucket_id, name, metadata) values (p_bucket, p_path, '{"size": 10}');
  perform tests.act_as(v_uid);
  return public.asset_mark_uploaded(jsonb_build_object('protocol_version', 2, 'asset_id', p_asset));
end;
$$;
create function pg_temp.job(p_item uuid) returns app_private.jobs
language sql
as $$
  select * from app_private.jobs where item_id = p_item and kind = 'title'
$$;
create function pg_temp.vt(p_item uuid) returns timestamptz
language sql
as $$
  select m.vt from pgmq.q_title m where m.msg_id = (pg_temp.job(p_item)).msg_id
$$;
-- Claims from the shared title queue (other users' claims roll back with the test) and keeps every claim of a
-- scenario item in pg_temp.claims; the claim of p_item, or null.
create temp table claims (item_id uuid primary key, claim jsonb not null);
create function pg_temp.claim(p_item uuid) returns jsonb
language plpgsql
as $$
declare
  v jsonb;
begin
  for i in 1 .. 5 loop
    select c.claim into v from pg_temp.claims c where c.item_id = p_item;
    exit when v is not null;
    insert into pg_temp.claims
    select (j ->> 'item_id')::uuid, j from jsonb_array_elements(public.job_claim(jsonb_build_object('queue', 'title',
      'max', 50, 'vt_seconds', 60)) -> 'jobs') j
    on conflict (item_id) do update set claim = excluded.claim;
  end loop;
  delete from pg_temp.claims c where c.item_id = p_item;
  return v;
end;
$$;
create function pg_temp.call_state(p_fn regprocedure) returns text
language plpgsql
as $$
begin
  execute format('select %s(''{}''::jsonb)', p_fn::regproc);
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
grant execute on function pg_temp.asset(uuid, text, text, uuid, uuid), pg_temp.uploaded(uuid, text, text)
  to authenticated;
grant execute on function pg_temp.call_state(regprocedure) to anon, authenticated, service_role;
grant execute on function pg_temp.claim(uuid), pg_temp.job(uuid), pg_temp.vt(uuid) to service_role;
grant all on table pg_temp.claims to service_role;

-- ---------------------------------------------------------------------------------------------
-- Catalog (6)
-- ---------------------------------------------------------------------------------------------

select is(array(select c from unnest(array['ai_title', 'ai_facts', 'ai_basis', 'ai_model', 'ai_named_at']) c
                where not exists (select 1 from information_schema.columns i where i.table_schema = 'public'
                                  and i.table_name = 'item_attributes' and i.column_name = c)),
  '{}'::text[], 'item_attributes has the ai_* columns');
select is(array(select f from unnest(:'fns'::text[]) f where to_regprocedure(f) is null), '{}'::text[],
  'the three RPCs exist');
select is(
  array(select f from unnest(:'fns'::text[]) f
        where not has_function_privilege('service_role', f, 'EXECUTE')
           or has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('public', f, 'EXECUTE')
           or has_function_privilege('authenticated', f, 'EXECUTE')),
  '{}'::text[], 'they are executable by service_role only');
select tests.act_as('ait_a');
select is(array(select pg_temp.call_state(f::regprocedure) from unnest(:'fns'::text[]) f),
  array['42501', '42501', '42501'], 'an authenticated caller cannot run them');
select tests.act_as_postgres();
select is((select count(*)::int from cron.job where jobname = 'saver-ai-titles' and schedule = '* * * * *'), 1,
  'the sweep runs every minute');
select ok(exists (select 1 from pgmq.list_queues() q where q.queue_name = 'title'), 'the title queue exists');

-- ---------------------------------------------------------------------------------------------
-- Items: an image with an uploaded original and thumbnail, a product, a note, an image whose thumbnail is
-- still uploading; user B has an image too.
-- ---------------------------------------------------------------------------------------------

select tests.act_as('ait_a');
select tests.register_device(:'dev_a', 'mac') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'img1', jsonb_build_object('type', 'image', 'captured_by', 'mac', 'title', :'img1_title',
    'source_url', 'https://poems.example/ink', 'source_domain', 'poems.example'), tests.hlc(1, :'dev_a')),
  tests.change('assets', :'o1', pg_temp.asset(:'img1', 'original', :'sha_o1', :'a', :'dev_a'), tests.hlc(1, :'dev_a')),
  tests.change('assets', :'t1', pg_temp.asset(:'img1', 'thumbnail', :'sha_t1', :'a', :'dev_a'), tests.hlc(1, :'dev_a')),
  tests.change('items', :'img1', jsonb_build_object('cover_asset_id', :'o1'), tests.hlc(2, :'dev_a')),
  tests.change('items', :'prod1', '{"type": "product", "captured_by": "extension",
    "title": "13\" Rainfall Shower System with Handheld, Brushed Nickel"}', tests.hlc(1, :'dev_a')),
  tests.change('product_details', :'prod1', '{"shop": "Bath Depot", "category": "Showerheads", "price": 89}',
    tests.hlc(1, :'dev_a')),
  tests.change('items', :'note1', '{"type": "note", "captured_by": "mac", "title": "decor - ideas"}',
    tests.hlc(1, :'dev_a')),
  tests.change('items', :'img2', '{"type": "image", "captured_by": "mac", "title": "(no subject) - 4"}',
    tests.hlc(1, :'dev_a')),
  tests.change('assets', :'t2', pg_temp.asset(:'img2', 'thumbnail', :'sha_t2', :'a', :'dev_a'), tests.hlc(1, :'dev_a'))
)) as ignored \gset
select pg_temp.uploaded(:'o1', 'originals', :'a' || '/' || :'sha_o1') as ignored \gset
select pg_temp.uploaded(:'t1', 'derived', :'a' || '/' || :'sha_t1') as ignored \gset
select tests.act_as('ait_b');
select tests.register_device(:'dev_b', 'web') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', :'img_b', '{"type": "image", "captured_by": "web", "title": "decor - 2"}',
    tests.hlc(1, :'dev_b')))) as ignored \gset

-- Clients cannot write the AI fields (2)
select tests.act_as('ait_a');
select is(tests.push1(:'dev_a', tests.change('item_attributes', :'img1', '{"ai_title": "Mine"}', tests.hlc(3, :'dev_a')))
  ->> 'status', 'forbidden_field', 'a client cannot write ai_title');
select tests.act_as_postgres();
select is((select count(*)::int from public.item_attributes where id = :'img1'), 0, 'and nothing was written');

-- ---------------------------------------------------------------------------------------------
-- The sweep (8)
-- ---------------------------------------------------------------------------------------------

select is(app_private.enqueue_ai_titles(now(), 200, :'a'), 0, 'an item saved under 30 s ago waits');
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a'), 3,
  'the image, the product and the second image get a title job; the note does not');
select is(array(select i.title from public.items i join app_private.jobs j on j.item_id = i.id and j.kind = 'title'
                where i.user_id = :'a' order by i.title),
  array['(no subject) - 4', '13" Rainfall Shower System with Handheld, Brushed Nickel', :'img1_title'],
  'one job each');
select results_eq(format($$select state, input_key, attempts from app_private.jobs where item_id = %L and kind = 'title'$$,
  :'img1'), $$values ('queued', 'title:v1', 0)$$, 'queued with input_key title:v1');
select ok(pg_temp.vt(:'img1') is not null, 'its message is in the title queue');
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a'), 0, 'a second sweep opens nothing');
select is((select count(*)::int from app_private.jobs where item_id = :'img_b'), 0,
  'the per-user sweep leaves user B alone');
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'b'), 1, 'B''s image gets its job');

-- Trash cancels, restore reopens (2)
select tests.act_as('ait_a');
select tests.push1(:'dev_a', tests.change('items', :'prod1', '{}', tests.hlc(5, :'dev_a'), 'delete')) as ignored \gset
select tests.act_as_postgres();
select is((pg_temp.job(:'prod1')).state, 'cancelled', 'an item put in Trash cancels its title job');
select tests.act_as('ait_a');
select tests.push1(:'dev_a', tests.change('items', :'prod1', '{}', tests.hlc(6, :'dev_a'), 'restore')) as ignored \gset
select tests.act_as_postgres();
select app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a') as ignored \gset
select is((pg_temp.job(:'prod1')).state, 'queued', 'the sweep reopens it when the item is restored');

-- Daily cap (2)
select tests.act_as_postgres();
insert into public.assistant_calls (id, user_id, seq, mode, model, input_tokens, output_tokens, cost_usd,
  target_kind, at)
select gen_random_uuid(), :'b', 0, 'title', 'claude-haiku-5-5', 1, 1, 0, 'item', now()
from generate_series(1, app_private.ai_title_daily_cap(:'b'));
select tests.act_as_service_role();
select is(pg_temp.claim(:'img_b'), null, 'a user at the daily cap is not claimed');
select tests.act_as_postgres();
select ok(pg_temp.vt(:'img_b') >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day',
  'the job waits for the next UTC day');

-- ---------------------------------------------------------------------------------------------
-- Claim: inputs and deferrals (9)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_service_role();
select pg_temp.claim(:'img1') as c_img1 \gset
select is(:'c_img1'::jsonb #>> '{inputs,item,title}', :'img1_title', 'the claim hands over the title');
select is(:'c_img1'::jsonb #>> '{inputs,item,type}', 'image', 'and the type');
select is(:'c_img1'::jsonb #>> '{inputs,image,role}', 'thumbnail', 'the image is the uploaded thumbnail');
select is(:'c_img1'::jsonb #>> '{inputs,image,path}', :'a' || '/' || :'sha_t1', 'with its bucket path');
select pg_temp.claim(:'prod1') as c_prod1 \gset
select is(:'c_prod1'::jsonb #>> '{inputs,product,shop}', 'Bath Depot', 'a product hands over its shop');
select ok(:'c_prod1'::jsonb #> '{inputs,image}' is null, 'and no image when it has none');

select is(pg_temp.claim(:'img2'), null, 'an image still uploading is not claimed');
select tests.act_as_postgres();
select results_eq(format($$select state, attempts from app_private.jobs where item_id = %L and kind = 'title'$$, :'img2'),
  $$values ('queued', 0)$$, 'it stays queued and no attempt counts');
select ok(pg_temp.vt(:'img2') > now() + interval '90 seconds', 'its message comes back in two minutes');

-- ---------------------------------------------------------------------------------------------
-- ai_title_complete (10)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_service_role();
select public.ai_title_complete(jsonb_build_object('job_id', :'c_img1'::jsonb ->> 'job_id',
  'claim_token', :'c_img1'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', 'Ink Poem',
  'facts', '{"dimensions": "21.5 x 9 in", "details": ["Signed", "Framed"]}'::jsonb, 'basis', :'img1_title',
  'model', 'claude-haiku-5-5', 'usage', '{"input_tokens": 700, "output_tokens": 90, "cost_usd": 0.0001}'::jsonb)) as done1 \gset
select is(:'done1'::jsonb ->> 'status', 'done', 'ai_title_complete answers done');
select tests.act_as_postgres();
select results_eq(format($$select ai_title, ai_facts, ai_basis, ai_model, ai_named_at is not null, attributes,
  user_overrides from public.item_attributes where id = %L$$, :'img1'),
  format($$values ('Ink Poem'::text, '{"dimensions": "21.5 x 9 in", "details": ["Signed", "Framed"]}'::jsonb, %L::text,
    'claude-haiku-5-5'::text, true, null::jsonb, null::jsonb)$$, :'img1_title'),
  'the AI title and facts land in item_attributes; attributes and user_overrides stay empty (TEST-22)');
select is((select title from public.items where id = :'img1'), :'img1_title', 'items.title is not changed');
select results_eq(format($$select mode, model, input_tokens, output_tokens, cost_usd, target_kind, target_id
  from public.assistant_calls where user_id = %L$$, :'a'),
  format($$values ('title'::text, 'claude-haiku-5-5'::text, 700, 90, 0.0001::numeric(10, 4), 'item'::text, %L::uuid)$$,
    :'img1'), 'the call is logged with its cost');
select is((pg_temp.job(:'img1')).state, 'done', 'the job is done');
select ok((select seq from public.item_attributes where id = :'img1') > 0
  and exists (select 1 from app_private.change_log where user_id = :'a' and entity = 'item_attributes'
              and entity_id = :'img1'), 'the row syncs (it is in the change log)');

-- Refused outputs (3)
select tests.act_as_service_role();
select is(public.job_complete(jsonb_build_object('job_id', :'c_prod1'::jsonb ->> 'job_id',
  'claim_token', :'c_prod1'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'outputs', jsonb_build_array(
    jsonb_build_object('entity', 'item_attributes', 'id', :'prod1', 'fields',
      '{"ai_title": "Shower", "user_overrides": {"ai_title": false}}'::jsonb)))) #>> '{error,field}',
  'user_overrides', 'a title job cannot write user_overrides');
select is(public.ai_title_complete(jsonb_build_object('job_id', :'c_prod1'::jsonb ->> 'job_id',
  'claim_token', :'c_prod1'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', '   ')) ->> 'status',
  'invalid', 'an empty title is refused');
select is(public.ai_title_complete(jsonb_build_object('job_id', :'c_prod1'::jsonb ->> 'job_id',
  'claim_token', :'c_prod1'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', repeat('x', 81))) ->> 'status',
  'invalid', 'a title over 80 characters is refused');

-- The user's Undo is a map key of their own (1)
select tests.act_as('ait_a');
select is(tests.push(:'dev_a', jsonb_build_array(tests.change('item_attributes', :'img1',
  '{"user_overrides": {"ai_title": false}}', tests.hlc(9, :'dev_a'))), '{"protocol_version": 2}') #>> '{acks,0,status}',
  'applied', 'the user can turn the AI title off (user_overrides.ai_title = false)');

-- ---------------------------------------------------------------------------------------------
-- ai_title_fail (3)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_service_role();
select public.ai_title_fail(jsonb_build_object('job_id', :'c_prod1'::jsonb ->> 'job_id',
  'claim_token', :'c_prod1'::jsonb ->> 'claim_token', 'error', 'model_unavailable', 'retryable', true,
  'model', 'claude-haiku-5-5', 'usage', '{"input_tokens": 300, "output_tokens": 0, "cost_usd": 0.0001}'::jsonb)) as fail1 \gset
select is(:'fail1'::jsonb ->> 'status', 'queued', 'a retryable failure queues the job again');
select tests.act_as_postgres();
select is((select count(*)::int from public.assistant_calls where user_id = :'a' and target_id = :'prod1'), 1,
  'a failure that cost tokens is logged');
select tests.act_as_postgres();
update app_private.jobs set next_attempt_at = null where id = (:'c_prod1'::jsonb ->> 'job_id')::uuid;
select pgmq.set_vt('title', (pg_temp.job(:'prod1')).msg_id, 0) as ignored \gset
select tests.act_as_service_role();
select pg_temp.claim(:'prod1') as c_prod2 \gset
select is(public.ai_title_fail(jsonb_build_object('job_id', :'c_prod2'::jsonb ->> 'job_id',
  'claim_token', :'c_prod2'::jsonb ->> 'claim_token', 'error', 'refused', 'retryable', false)) ->> 'status',
  'failed', 'a refusal fails the job');

-- ---------------------------------------------------------------------------------------------
-- Review fixes: no head-of-line blocking, capped users not enqueued, long titles, separate caps (11)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
select is(array(select c.conname::text from pg_constraint c
                where c.conname in ('assistant_calls_mode_check', 'jobs_kind_check') and c.convalidated order by 1),
  array['assistant_calls_mode_check', 'jobs_kind_check'], 'the swapped constraints are validated');
-- Research spend over the assistant's monthly cap does not stop titles (titles have their own cap).
insert into public.assistant_calls (id, user_id, seq, mode, model, input_tokens, output_tokens, cost_usd,
  target_kind, at)
values (gen_random_uuid(), :'a', 0, 'research', 'claude-opus-5-5', 1, 1, 25, 'global', now());
select is(app_private.assistant_month_usd(:'a', now()), 25.0000::numeric,
  'the assistant''s monthly spend leaves title calls out');
select is(app_private.ai_title_month_usd(:'a', now()), 0.0002::numeric, 'titles count their own spend');
-- Shared stack: hide other users' title messages for the rest of the test (rolled back).
update pgmq.q_title q set vt = now() + interval '1 hour'
where not exists (select 1 from app_private.jobs j where j.msg_id = q.msg_id and j.user_id = :'a');
-- Seven images whose thumbnails are still uploading, then one ready product with a 3,000-character title.
create function pg_temp.uploading_images(p_uid uuid, p_device uuid, p_n int) returns void
language plpgsql
as $$
declare
  v_item uuid;
  v_sha text;
begin
  for i in 1 .. p_n loop
    v_item := gen_random_uuid();
    v_sha := encode(sha256(('ait-up-' || i || '-' || v_item)::bytea), 'hex');
    perform tests.push(p_device, jsonb_build_array(
      tests.change('items', v_item, '{"type": "image", "captured_by": "mac", "title": "decor - 9"}',
        tests.hlc(20 + i, p_device)),
      tests.change('assets', gen_random_uuid(), pg_temp.asset(v_item, 'thumbnail', v_sha, p_uid, p_device),
        tests.hlc(20 + i, p_device))));
  end loop;
end;
$$;
grant execute on function pg_temp.uploading_images(uuid, uuid, int) to authenticated;
select tests.act_as('ait_a');
select pg_temp.uploading_images(:'a', :'dev_a', 7);
select tests.act_as_postgres();
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a'), 7, 'seven uploading images queued');
select tests.act_as('ait_a');
select tests.push(:'dev_a', jsonb_build_array(tests.change('items', :'ready1',
  jsonb_build_object('type', 'product', 'captured_by', 'extension', 'title', '  ' || repeat('Lamp ', 600)),
  tests.hlc(40, :'dev_a')))) as ignored \gset
select tests.act_as_postgres();
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a'), 1, 'then the ready product');
select tests.act_as_service_role();
select public.job_claim('{"queue": "title", "max": 1, "vt_seconds": 60}') as hol \gset
select is(:'hol'::jsonb #>> '{jobs,0,item_id}', :'ready1',
  'a claim of one reads past the deferred messages to the ready item');
select tests.act_as_postgres();
select is((select count(*)::int from pgmq.q_title q join app_private.jobs j on j.msg_id = q.msg_id
           where j.user_id = :'a' and j.state = 'queued' and q.vt > now() + interval '90 seconds'
             and j.item_id not in (:'img2')), 7, 'the seven uploading images wait two minutes');
select is(char_length(:'hol'::jsonb #>> '{jobs,0,inputs,item,title}'), 499,
  'a long title is trimmed, cut to 500 characters and trimmed again ("Lamp " x 600: 499)');
select tests.act_as_service_role();
select is(public.ai_title_complete(jsonb_build_object('job_id', :'hol'::jsonb #>> '{jobs,0,job_id}',
  'claim_token', :'hol'::jsonb #>> '{jobs,0,claim_token}', 'input_key', 'title:v1', 'title', 'Table Lamp',
  'basis', :'hol'::jsonb #>> '{jobs,0,inputs,item,title}', 'model', 'claude-haiku-5-5',
  'usage', '{"input_tokens": 10, "output_tokens": 5, "cost_usd": 0.0001}'::jsonb)) ->> 'status', 'done',
  'and its name is recorded');

-- The monthly title cap defers like the daily cap; a capped user is not even enqueued (2)
select tests.act_as_postgres();
insert into public.assistant_calls (id, user_id, seq, mode, model, input_tokens, output_tokens, cost_usd,
  target_kind, at)
values (gen_random_uuid(), :'a', 0, 'title', 'claude-haiku-5-5', 1, 1, app_private.ai_title_cap_usd(:'a'), 'item', now());
select tests.act_as('ait_a');
select tests.push(:'dev_a', jsonb_build_array(tests.change('items', :'ready2',
  '{"type": "product", "captured_by": "extension", "title": "Lamp"}', tests.hlc(41, :'dev_a')))) as ignored \gset
select tests.act_as_postgres();
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a'), 0,
  'a user at the monthly title cap gets no new jobs');
select tests.act_as('ait_b');
select tests.push(:'dev_b', jsonb_build_array(tests.change('items', :'img_b2',
  '{"type": "image", "captured_by": "web", "title": "decor - 3"}', tests.hlc(5, :'dev_b')))) as ignored \gset
select tests.act_as_postgres();
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'b'), 0,
  'nor does a user at the daily cap');
delete from public.assistant_calls where user_id = :'a' and cost_usd = app_private.ai_title_cap_usd(:'a');

-- ---------------------------------------------------------------------------------------------
-- Backfill (4)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
update app_private.ai_title_settings set since = now() + interval '1 second';
select tests.act_as('ait_a');
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'old1', '{"type": "snip", "captured_by": "mac", "title": "just start - 1"}', tests.hlc(10, :'dev_a')),
  tests.change('items', :'old2', '{"type": "auction", "captured_by": "mac", "title": "Mirror - 37 x 11 | B & H Auction"}',
    tests.hlc(10, :'dev_a')))) as ignored \gset
select tests.act_as_postgres();
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a'), 0,
  'items saved before the feature started are left to the backfill');
select tests.act_as_service_role();
select is(public.ai_titles_backfill(jsonb_build_object('user_id', :'a', 'limit', 1)) - 'server_time',
  '{"status": "ok", "created": 1, "remaining": 2}'::jsonb, 'the backfill opens at most limit jobs');
select is(public.ai_titles_backfill(jsonb_build_object('user_id', :'a', 'limit', 50)) - 'server_time',
  '{"status": "ok", "created": 2, "remaining": 0}'::jsonb, 'a second call resumes where it stopped');
select is(public.ai_titles_backfill(jsonb_build_object('user_id', :'a')) - 'server_time',
  '{"status": "ok", "created": 0, "remaining": 0}'::jsonb, 'and a third has nothing left');

select * from finish();
rollback;
