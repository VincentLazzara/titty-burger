-- pgtap:note_assets (WP-10.25, spec Rev 11 LIB-17, ADR-0017, docs/dev-plan/07 §5): a note's pictures and sketches
-- are assets of the item. Role note_image lives in bucket originals; sketch (the 2x PNG) and sketch_data (the
-- strokes as JSON) live in bucket derived. Each role is refused in the other bucket, and unknown roles are still
-- refused. The roles that were there before keep their buckets.
begin;
select plan(9);

select tests.create_user('na_a') as a \gset
select gen_random_uuid() as dev, gen_random_uuid() as note, gen_random_uuid() as photo, gen_random_uuid() as png,
       gen_random_uuid() as strokes \gset

create function pg_temp.asset(p_dev uuid, p_id uuid, p_item uuid, p_role text, p_sha text, p_bucket text,
  p_mime text default 'image/png')
returns jsonb
language sql
as $$
  select tests.change('assets', p_id, jsonb_build_object('item_id', p_item, 'role', p_role,
    'acquisition', 'page_local', 'mime', p_mime, 'bytes', 10, 'sha256', p_sha, 'bucket', p_bucket,
    'storage_path', (select auth.uid())::text || '/' || p_sha, 'state', 'pending_upload', 'origin_device_id', p_dev),
    tests.hlc(1, p_dev))
$$;
grant execute on function pg_temp.asset(uuid, uuid, uuid, text, text, text, text) to authenticated;

create function pg_temp.sha(p_text text) returns text
language sql
as $$ select encode(sha256(convert_to(p_text, 'UTF8')), 'hex') $$;
grant execute on function pg_temp.sha(text) to authenticated;

select tests.act_as('na_a');
select tests.register_device(:'dev', 'web') as ignored \gset

select is(tests.push1(:'dev', tests.change('items', :'note', jsonb_build_object('type', 'note',
  'captured_by', 'extension', 'title', 'Garden plan'), tests.hlc(1, :'dev'))) ->> 'status', 'applied',
  'the note is created');

-- ---------------------------------------------------------------------------------------------
-- The three roles in their buckets (4)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev', jsonb_build_array(
  pg_temp.asset(:'dev', :'photo', :'note', 'note_image', pg_temp.sha('na-photo'), 'originals', 'image/jpeg'),
  pg_temp.asset(:'dev', :'png', :'note', 'sketch', pg_temp.sha('na-png'), 'derived'),
  pg_temp.asset(:'dev', :'strokes', :'note', 'sketch_data', pg_temp.sha('na-strokes'), 'derived',
    'application/json'))) as r \gset
select is(
  array(select a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a),
  array['applied', 'applied', 'applied'], 'a note picture, a sketch and its strokes are applied');
select is(array(select role || ':' || bucket from public.assets where item_id = :'note' order by role),
  array['note_image:originals', 'sketch:derived', 'sketch_data:derived'], 'each role is stored in its bucket');
select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pall \gset
select is(
  array(select c -> 'row' ->> 'role' from jsonb_array_elements(:'pall'::jsonb -> 'changes') c
        where c ->> 'entity' = 'assets' and c -> 'row' ->> 'item_id' = :'note' order by 1),
  array['note_image', 'sketch', 'sketch_data'], 'a pull carries the three assets to the other devices');
select is(
  (select c -> 'row' ->> 'mime' from jsonb_array_elements(:'pall'::jsonb -> 'changes') c
   where c ->> 'id' = :'strokes'),
  'application/json', 'the strokes keep their type');

-- ---------------------------------------------------------------------------------------------
-- Wrong buckets and unknown roles are refused (4)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev', pg_temp.asset(:'dev', gen_random_uuid(), :'note', 'note_image',
  pg_temp.sha('na-photo-2'), 'derived', 'image/jpeg')) ->> 'status', 'invalid',
  'a note picture is refused in bucket derived');
select is(tests.push1(:'dev', pg_temp.asset(:'dev', gen_random_uuid(), :'note', 'sketch',
  pg_temp.sha('na-png-2'), 'originals')) ->> 'status', 'invalid', 'a sketch is refused in bucket originals');
select is(tests.push1(:'dev', pg_temp.asset(:'dev', gen_random_uuid(), :'note', 'sketch_data',
  pg_temp.sha('na-strokes-2'), 'originals', 'application/json')) ->> 'status', 'invalid',
  'sketch strokes are refused in bucket originals');
select is(tests.push1(:'dev', pg_temp.asset(:'dev', gen_random_uuid(), :'note', 'drawing',
  pg_temp.sha('na-drawing'), 'derived')) ->> 'status', 'invalid', 'an unknown role is still refused');

select * from finish();
rollback;
