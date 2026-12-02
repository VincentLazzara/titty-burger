-- pgtap:ai_notes (WP-10.47, 0036 and 0037): the note pass. Notes with words get a title job; a note being written waits; the
-- claim hands over the note, the user's tags and collections; the answer's new tags are written on the item
-- (uuid_v5(NS_AI_TAG, item:tag_norm), listed in ai_facts.tags), a removed one never comes back, and the
-- suggested collection is kept only when it is one of the user's. Other types never get tags.
begin;
select plan(25);

select tests.create_user('ain_a') as a \gset
select tests.create_user('ain_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as note1, gen_random_uuid() as note2, gen_random_uuid() as empty1, gen_random_uuid() as img1,
       gen_random_uuid() as rev1, gen_random_uuid() as rev2, gen_random_uuid() as art, gen_random_uuid() as apt,
       gen_random_uuid() as bath, gen_random_uuid() as old1, gen_random_uuid() as mem1, gen_random_uuid() as tag1,
       gen_random_uuid() as other_col \gset

select tests.act_as('ain_b');
select tests.register_device(:'dev_b', 'web') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('collections', :'other_col', '{"name": "Not yours", "sort_key": "a"}', tests.hlc(1, :'dev_b'))
)) as ignored \gset

select tests.act_as('ain_a');
select tests.register_device(:'dev_a', 'web') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('collections', :'art', '{"name": "Art Ideas", "sort_key": "a"}', tests.hlc(1, :'dev_a')),
  tests.change('collections', :'apt', '{"name": "Apartment", "sort_key": "b"}', tests.hlc(1, :'dev_a')),
  tests.change('collections', :'bath', jsonb_build_object('name', 'Bathroom', 'sort_key', 'c', 'parent_id', :'apt'),
    tests.hlc(1, :'dev_a')),
  tests.change('items', :'old1', '{"type": "image", "captured_by": "web", "title": "Pen plotter portrait"}',
    tests.hlc(1, :'dev_a')),
  tests.change('item_collections', :'mem1', jsonb_build_object('item_id', :'old1', 'collection_id', :'art',
    'added_at', now()),
    tests.hlc(1, :'dev_a')),
  tests.change('item_tags', :'tag1', jsonb_build_object('item_id', :'old1', 'tag', 'Plotter', 'source', 'user',
    'added_at', now()),
    tests.hlc(1, :'dev_a')),
  tests.change('items', :'note1', '{"type": "note", "captured_by": "web"}', tests.hlc(1, :'dev_a')),
  tests.change('note_revisions', :'rev1', jsonb_build_object('item_id', :'note1', 'device_id', :'dev_a',
    'body_md', 'pen plot + oil painting. make it look unrendered'), tests.hlc(1, :'dev_a')),
  tests.change('items', :'note2', '{"type": "note", "captured_by": "web"}', tests.hlc(1, :'dev_a')),
  tests.change('note_revisions', :'rev2', jsonb_build_object('item_id', :'note2', 'device_id', :'dev_a',
    'body_md', 'paint the bathroom green'), tests.hlc(1, :'dev_a')),
  tests.change('items', :'empty1', '{"type": "note", "captured_by": "web"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'img1', '{"type": "image", "captured_by": "web", "title": "decor - 2"}', tests.hlc(1, :'dev_a'))
)) as ignored \gset
select tests.act_as_postgres();

-- Sweep (4)
select ok(app_private.ai_title_types() @> array['note'], 'notes are titled');
select ok(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a') >= 3, 'the sweep opens jobs');
select is((select count(*)::int from app_private.jobs where item_id in (:'note1', :'note2') and kind = 'title'), 2,
  'both notes with words get a title job');
select is((select count(*)::int from app_private.jobs where item_id = :'empty1'), 0, 'an empty note does not');

-- Being written (2)
select is(app_private.ai_title_defer((select j from app_private.jobs j where j.item_id = :'note1' and j.kind = 'title'),
  now() + interval '1 minute'), 60, 'a note with a revision in the last two minutes waits');
select is(app_private.ai_title_defer((select j from app_private.jobs j where j.item_id = :'note1' and j.kind = 'title'),
  now() + interval '3 minutes'), null, 'and is claimed once the writing stops');

-- Inputs (5)
select app_private.job_inputs(j) as in1 from app_private.jobs j where j.item_id = :'note1' and j.kind = 'title' \gset
select is(:'in1'::jsonb #>> '{item,note}', 'pen plot + oil painting. make it look unrendered', 'the note''s text');
select is(:'in1'::jsonb -> 'tags', '["Plotter"]'::jsonb, 'the user''s tags');
select is((select c ->> 'name' from jsonb_array_elements(:'in1'::jsonb -> 'collections') c where c ->> 'id' = :'bath'),
  'Apartment / Bathroom', 'a child collection is named under its parent');
select is((select c -> 'examples' from jsonb_array_elements(:'in1'::jsonb -> 'collections') c where c ->> 'id' = :'art'),
  '["Pen plotter portrait"]'::jsonb, 'a collection shows what is in it');
select ok((select app_private.job_inputs(j) -> 'collections' from app_private.jobs j
           where j.item_id = :'img1' and j.kind = 'title') is null, 'an image hands over no collections');

-- Completion (9)
-- The title queue is shared: claim everything once and keep this test's jobs (other claims roll back with it).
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
-- The revisions are old enough now.
update public.note_revisions set created_at = now() - interval '10 minutes' where id in (:'rev1', :'rev2');
-- An image without a picture waits ten minutes after its save; this one is older.
update public.items set created_at = now() - interval '1 hour' where id = :'img1';
select tests.act_as_service_role();
select pg_temp.claim(:'note1') as c1 \gset
select public.ai_title_complete(jsonb_build_object('job_id', :'c1'::jsonb ->> 'job_id',
  'claim_token', :'c1'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', 'Pen Plot and Oil Painting',
  'tags', '["#art", "plotter", "Painting", "ART", "a", "b"]'::jsonb,
  'facts', jsonb_build_object('collection_id', :'art', 'formatted', 'Pen plot + oil painting.', 'formatted_from', 'x'),
  'basis', '', 'model', 'deepseek/deepseek-v4.1-flash',
  'usage', '{"input_tokens": 700, "output_tokens": 40, "cost_usd": 0.0001}'::jsonb)) as r1 \gset
select tests.act_as_postgres();
select is(:'r1'::jsonb ->> 'status', 'done', 'the note''s job completes');
select is(:'r1'::jsonb -> 'tags_added', '["art", "plotter", "Painting"]'::jsonb,
  'at most three new tags, # dropped, one per normalized form');
select is((select array_agg(t.tag order by t.tag_norm) from public.item_tags t
           where t.item_id = :'note1' and t.deleted_at is null), array['art', 'Painting', 'plotter'], 'they are on the note');
select is((select t.id from public.item_tags t where t.item_id = :'note1' and t.tag = 'art'),
  app_private.ai_tag_id(:'note1', 'art'), 'with the AI tag id');
select is((select ai_facts -> 'tags' from public.item_attributes where id = :'note1'), '["art", "plotter", "Painting"]'::jsonb,
  'ai_facts lists them');
select is((select ai_facts ->> 'collection_id' from public.item_attributes where id = :'note1'), :'art',
  'the suggested collection is kept');

-- A removed AI tag never comes back; a collection that is not the user's is dropped.
update public.item_tags set deleted_at = now() where item_id = :'note1' and tag = 'art';
select is(app_private.ai_tags_new(:'a', :'note1', '["Art", "new one"]'::jsonb), array['new one'],
  'a removed AI tag is not added again');
select tests.act_as_service_role();
select pg_temp.claim(:'note2') as c2 \gset
select public.ai_title_complete(jsonb_build_object('job_id', :'c2'::jsonb ->> 'job_id',
  'claim_token', :'c2'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', 'Paint the Bathroom Green',
  'tags', '[]'::jsonb, 'facts', jsonb_build_object('collection_id', :'other_col'), 'basis', '',
  'model', 'deepseek/deepseek-v4.1-flash')) as r2 \gset
select tests.act_as_postgres();
select ok((select ai_facts is null or not ai_facts ? 'collection_id' from public.item_attributes where id = :'note2'),
  'another user''s collection is never suggested');
select tests.act_as_service_role();
select pg_temp.claim(:'img1') as c3 \gset
select public.ai_title_complete(jsonb_build_object('job_id', :'c3'::jsonb ->> 'job_id',
  'claim_token', :'c3'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', 'Decor',
  'tags', '["decor"]'::jsonb, 'facts', jsonb_build_object('collection_id', :'art'), 'basis', 'decor - 2',
  'model', 'deepseek/deepseek-v4.1-flash')) as r3 \gset
select tests.act_as_postgres();
select is((select count(*)::int from public.item_tags where item_id = :'img1'), 0, 'an image never gets tags');

-- 0037: the pass's own tags are not handed over as the user's, and a rerun replaces them (5)
select is(app_private.ai_note_tags(:'a'), '["Plotter"]'::jsonb, 'AI tags are not handed over as the user''s');
select gen_random_uuid() as mine \gset
select tests.act_as('ain_a');
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('item_tags', :'mine', jsonb_build_object('item_id', :'note1', 'tag', 'mine', 'source', 'user',
    'added_at', now()), tests.hlc(2, :'dev_a'))
)) as ignored \gset
select tests.act_as_postgres();
select app_private.job_open(j.id) as ignored from app_private.jobs j where j.item_id = :'note1' and j.kind = 'title' \gset
delete from pg_temp.claimed where item_id = :'note1';
select tests.act_as_service_role();
select pg_temp.claim(:'note1') as c4 \gset
select public.ai_title_complete(jsonb_build_object('job_id', :'c4'::jsonb ->> 'job_id',
  'claim_token', :'c4'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', 'Pen Plot and Oil Painting',
  'tags', '["painting", "lighting", "art"]'::jsonb, 'facts', '{}'::jsonb, 'basis', '',
  'model', 'deepseek/deepseek-v4.1-flash')) as r4 \gset
select tests.act_as_postgres();
select is((select array_agg(t.tag order by t.tag_norm) from public.item_tags t
           where t.item_id = :'note1' and t.deleted_at is null), array['lighting', 'mine', 'Painting'],
  'the rerun keeps a repeated AI tag, drops the one it left out, adds a new one and keeps the user''s');
select is(:'r4'::jsonb -> 'tags_added', '["lighting"]'::jsonb, 'it names the tag it added');
select is((select ai_facts -> 'tags' from public.item_attributes where id = :'note1'), '["Painting", "lighting"]'::jsonb,
  'ai_facts lists the pass''s tags now on the note');
select ok((select ai_facts is null or not ai_facts ? 'collection_id' from public.item_attributes where id = :'note1'),
  'a rerun without a suggestion clears the old one');

select * from finish();
rollback;
