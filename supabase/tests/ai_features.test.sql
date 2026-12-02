-- pgtap:ai_features (WP-10.52, 0038): the user's AI switches. user_settings.ai_features is a map field merged per
-- key; a switch that is off stops the sweep from opening a job when nothing else is wanted, is passed to the model as
-- `want`, and takes its part out of the completion (a name, a note's tags, collection or tidied text). Turning a
-- switch back on takes only what was saved since.
begin;
select plan(22);

select tests.create_user('aif_a') as a \gset
select gen_random_uuid() as dev \gset
select gen_random_uuid() as note1, gen_random_uuid() as rev1, gen_random_uuid() as link1, gen_random_uuid() as col \gset

select tests.act_as('aif_a');
select tests.register_device(:'dev', 'web') as ignored \gset
select tests.push(:'dev', jsonb_build_array(
  tests.change('collections', :'col', '{"name": "Bathroom", "sort_key": "a"}', tests.hlc(1, :'dev')),
  tests.change('items', :'note1', '{"type": "note", "captured_by": "web"}', tests.hlc(1, :'dev')),
  tests.change('note_revisions', :'rev1', jsonb_build_object('item_id', :'note1', 'device_id', :'dev',
    'body_md', 'paint the bathroom green'), tests.hlc(1, :'dev')),
  tests.change('items', :'link1', '{"type": "bookmark", "captured_by": "web", "title": "The Last Museum"}',
    tests.hlc(1, :'dev'))
)) as ignored \gset

-- Schema and sync (4)
select col_type_is('public', 'user_settings', 'ai_features', 'jsonb', 'user_settings.ai_features is jsonb');
select tests.act_as_postgres();
select ok(app_private.map_fields('user_settings') @> array['web_prefs', 'ai_features'],
  'ai_features is a map field beside web_prefs');
select ok((select array_agg(w) from jsonb_array_elements_text(app_private.entity_spec('user_settings') -> 'write') w)
  @> array['ai_features', 'web_prefs'], 'clients write ai_features');
select tests.act_as('aif_a');
select tests.push(:'dev', jsonb_build_array(
  tests.change('user_settings', :'a', '{"ai_features": {"names": false}}', tests.hlc(2, :'dev'))
)) as ignored \gset
select tests.push(:'dev', jsonb_build_array(
  tests.change('user_settings', :'a', '{"ai_features": {"note_tidy": false}}', tests.hlc(3, :'dev'))
)) as ignored \gset
select tests.act_as_postgres();
select is((select ai_features from public.user_settings where id = :'a'),
  '{"names": false, "note_tidy": false}'::jsonb, 'two switches written apart merge');

-- Reading the switches (6)
select ok(app_private.ai_on('{}'::jsonb, 'names'), 'a switch never set is on');
select ok(not app_private.ai_on('{"names": false}'::jsonb, 'names'), 'false is off');
select ok(app_private.ai_on('{"names": true}'::jsonb, 'names'), 'true is on');
select ok(not app_private.ai_on_for('{"names": true, "names_on_at": "2026-11-13T00:00:00Z"}'::jsonb, 'names',
  '2026-11-12T12:00:00Z'), 'turned back on: what was saved before stays as it is');
select ok(app_private.ai_on_for('{"names": true, "names_on_at": "2026-11-13T00:00:00Z"}'::jsonb, 'names',
  '2026-11-13T01:00:00Z'), 'and what is saved since is named');
select ok(not app_private.ai_title_wanted(:'a', 'bookmark', now()), 'names off: a web page has nothing wanted');

-- The sweep (2)
update public.items set created_at = now() - interval '5 minutes' where id in (:'note1', :'link1');
update public.note_revisions set created_at = now() - interval '10 minutes' where id = :'rev1';
select app_private.enqueue_ai_titles(now(), 200, :'a') as ignored \gset
select is((select count(*)::int from app_private.jobs where item_id = :'link1' and kind = 'title'), 0,
  'names off: the web page gets no job');
select is((select count(*)::int from app_private.jobs where item_id = :'note1' and kind = 'title'), 1,
  'the note still gets one: its tags and collection are on');

-- The inputs (4)
select app_private.job_inputs(j) as in1 from app_private.jobs j where j.item_id = :'note1' and j.kind = 'title' \gset
select is(:'in1'::jsonb -> 'want', '{"title": false, "tags": true, "collection": true, "formatted": false}'::jsonb,
  'the job says what is wanted');
select ok(:'in1'::jsonb ? 'tags' and :'in1'::jsonb ? 'collections', 'tags and collections are handed over');
update public.user_settings set ai_features = ai_features || '{"note_tags": false, "collection_suggest": false}'
  where id = :'a';
select app_private.job_inputs(j) as in2 from app_private.jobs j where j.item_id = :'note1' and j.kind = 'title' \gset
select ok(not (:'in2'::jsonb ? 'tags') and not (:'in2'::jsonb ? 'collections'),
  'with those off, the user''s tags and collections are not handed to the model');
select is(:'in2'::jsonb #>> '{item,note}', 'paint the bathroom green', 'the note itself still is');

-- The completion (6)
update public.user_settings set ai_features = '{"names": false, "note_tidy": false}' where id = :'a';
create table pg_temp.claimed (item_id uuid primary key, job jsonb);
grant all on table pg_temp.claimed to service_role;
create function pg_temp.claim(p_item uuid) returns jsonb
language plpgsql
as $$
declare
  v jsonb;
begin
  for i in 1 .. 10 loop
    select c.job into v from pg_temp.claimed c where c.item_id = p_item;
    exit when v is not null;
    insert into pg_temp.claimed
    select (j ->> 'item_id')::uuid, j from jsonb_array_elements(public.job_claim(jsonb_build_object('queue', 'title',
      'max', 50, 'vt_seconds', 60)) -> 'jobs') j
    on conflict do nothing;
  end loop;
  return v;
end;
$$;
grant execute on function pg_temp.claim(uuid) to service_role;
select tests.act_as_service_role();
select pg_temp.claim(:'note1') as c1 \gset
select public.ai_title_complete(jsonb_build_object('job_id', :'c1'::jsonb ->> 'job_id',
  'claim_token', :'c1'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', 'Paint the Bathroom Green',
  'tags', '["painting", "bathroom"]'::jsonb,
  'facts', jsonb_build_object('collection_id', :'col', 'formatted', 'Paint the bathroom green.', 'formatted_from', 'x'),
  'basis', '', 'model', 'deepseek/deepseek-v4.1-flash')) as r1 \gset
select tests.act_as_postgres();
select is(:'r1'::jsonb ->> 'status', 'done', 'the job completes');
select is((select ai_title from public.item_attributes where id = :'note1'), null, 'names off: no name is written');
select ok((select not (coalesce(ai_facts, '{}') ? 'formatted') from public.item_attributes where id = :'note1'),
  'tidy off: no tidied text');
select is((select ai_facts ->> 'collection_id' from public.item_attributes where id = :'note1'), :'col',
  'the collection suggestion, still on, is kept');
select is((select count(*)::int from public.item_tags where item_id = :'note1' and deleted_at is null), 2,
  'note tags, still on, are written');

-- Tags turned off later: a rerun keeps the pass's tags and adds none.
update public.user_settings set ai_features = ai_features || '{"note_tags": false}' where id = :'a';
select app_private.job_open(j.id) as ignored from app_private.jobs j where j.item_id = :'note1' and j.kind = 'title' \gset
delete from pg_temp.claimed where item_id = :'note1';
select tests.act_as_service_role();
select pg_temp.claim(:'note1') as c2 \gset
select public.ai_title_complete(jsonb_build_object('job_id', :'c2'::jsonb ->> 'job_id',
  'claim_token', :'c2'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', 'Paint the Bathroom Green',
  'tags', '["green"]'::jsonb, 'facts', '{}'::jsonb, 'basis', '', 'model', 'deepseek/deepseek-v4.1-flash')) as r2 \gset
select tests.act_as_postgres();
select is((select array_agg(tag order by tag) from public.item_tags where item_id = :'note1' and deleted_at is null),
  array['bathroom', 'painting'], 'tags off: the earlier tags stay and the new one is not added');

select * from finish();
rollback;
