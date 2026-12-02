-- pgtap:ai_titles_websites (WP-10.44): the title job of WP-10.38 also names saved web pages (bookmarks, links,
-- articles and videos). The sweep opens their jobs; a page saved in the last 30 minutes waits for its preview
-- lookup (items.preview_checked_at); the claim hands over the page's address and its share picture (role
-- preview); the answer's summary is stored in ai_facts. Notes are still not named.
begin;
select plan(12);

select tests.create_user('aiw_a') as a \gset
select gen_random_uuid() as dev_a \gset
select gen_random_uuid() as page1, gen_random_uuid() as page2, gen_random_uuid() as note1, gen_random_uuid() as img1,
       gen_random_uuid() as p1 \gset
select encode(sha256('aiw-p1'::bytea), 'hex') as sha_p1 \gset

select tests.act_as('aiw_a');
select tests.register_device(:'dev_a', 'web') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'page1', '{"type": "bookmark", "captured_by": "extension",
    "title": "Same Energy | Visual Search Engine", "source_url": "https://same.energy/",
    "source_domain": "same.energy", "source_description": "Same Energy is a visual search engine."}',
    tests.hlc(1, :'dev_a')),
  tests.change('assets', :'p1', jsonb_build_object('item_id', :'page1', 'role', 'preview', 'acquisition', 'page_local',
    'mime', 'image/png', 'bytes', 10, 'sha256', :'sha_p1', 'bucket', 'derived', 'storage_path', :'a' || '/' || :'sha_p1',
    'state', 'pending_upload', 'origin_device_id', :'dev_a'), tests.hlc(1, :'dev_a')),
  tests.change('items', :'page2', '{"type": "link", "captured_by": "web", "title": "react-window",
    "source_url": "https://github.com/bvaughn/react-window", "source_domain": "github.com"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'note1', '{"type": "note", "captured_by": "web", "title": "ideas"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'img1', '{"type": "image", "captured_by": "web", "title": "decor - 2",
    "source_url": "https://pics.example/a.jpg", "source_domain": "pics.example"}', tests.hlc(1, :'dev_a'))
)) as ignored \gset

select tests.act_as_postgres();
insert into storage.objects (bucket_id, name, metadata) values ('derived', :'a' || '/' || :'sha_p1', '{"size": 10}');
select tests.act_as('aiw_a');
select public.asset_mark_uploaded(jsonb_build_object('protocol_version', 2, 'asset_id', :'p1')) as ignored \gset
select tests.act_as_postgres();

-- Types and sweep (3)
select ok(app_private.ai_title_types() @> array['bookmark', 'link', 'article', 'video'],
  'bookmarks, links, articles and videos are titled');
select is(app_private.enqueue_ai_titles(now() + interval '1 minute', 200, :'a'), 3,
  'the two web pages and the image get a title job');
select is((select count(*)::int from app_private.jobs where item_id = :'note1'), 0, 'the note does not');

-- Waiting for the preview (3)
select is(app_private.ai_title_defer((select j from app_private.jobs j where j.item_id = :'page2' and j.kind = 'title'),
  now() + interval '1 minute'), 120, 'a new page whose preview has not been looked up waits two minutes');
select is(app_private.ai_title_defer((select j from app_private.jobs j where j.item_id = :'page2' and j.kind = 'title'),
  now() + interval '31 minutes'), null, 'but not past 30 minutes');
update public.items set preview_checked_at = now() where id in (:'page1', :'page2');
select is(app_private.ai_title_defer((select j from app_private.jobs j where j.item_id = :'page2' and j.kind = 'title'),
  now() + interval '1 minute'), null, 'once the preview was looked up it is claimed');

-- Inputs (4)
select app_private.job_inputs(j) as in1 from app_private.jobs j where j.item_id = :'page1' and j.kind = 'title' \gset
select is(:'in1'::jsonb #>> '{item,source_url}', 'https://same.energy/', 'a web page hands over its address');
select is(:'in1'::jsonb #>> '{item,type}', 'bookmark', 'and its type');
select is(:'in1'::jsonb #>> '{image,role}', 'preview', 'its share picture is the image');
select ok((select app_private.job_inputs(j) #> '{item,source_url}' from app_private.jobs j
           where j.item_id = :'img1' and j.kind = 'title') is null, 'an image does not hand over an address');

-- The summary is kept (2)
-- The title queue is shared: claim until page1's job comes out (other claims roll back with the test).
create function pg_temp.claim(p_item uuid) returns jsonb
language plpgsql
as $$
declare
  v jsonb;
begin
  for i in 1 .. 10 loop
    select j into v from jsonb_array_elements(public.job_claim(jsonb_build_object('queue', 'title', 'max', 50,
      'vt_seconds', 60)) -> 'jobs') j where (j ->> 'item_id')::uuid = p_item;
    exit when v is not null;
  end loop;
  return v;
end;
$$;
grant execute on function pg_temp.claim(uuid) to service_role;
select tests.act_as_service_role();
select pg_temp.claim(:'page1') as c1 \gset
select is(public.ai_title_complete(jsonb_build_object('job_id', :'c1'::jsonb ->> 'job_id',
  'claim_token', :'c1'::jsonb ->> 'claim_token', 'input_key', 'title:v1', 'title', 'Same Energy',
  'facts', '{"summary": "A visual search engine that finds images by how they look."}'::jsonb,
  'basis', 'Same Energy | Visual Search Engine', 'model', 'claude-haiku-5-5',
  'usage', '{"input_tokens": 700, "output_tokens": 40, "cost_usd": 0.0001}'::jsonb)) ->> 'status', 'done',
  'a web page''s title job completes');
select tests.act_as_postgres();
select is((select ai_facts ->> 'summary' from public.item_attributes where id = :'page1'),
  'A visual search engine that finds images by how they look.', 'and its summary is stored in ai_facts');

select * from finish();
rollback;
