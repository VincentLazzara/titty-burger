-- pgtap:ai_title_quality (0042): the naming job's cleaner inputs and fuller call log. A page title loses an image
-- viewer's suffix (and is dropped when only a hash file name is left); Pinterest's "Pin on <board>" becomes the board;
-- site boilerplate descriptions are dropped; a note's collection examples never include the note itself or domains,
-- and the job says which collections it is already in. assistant_calls keeps six decimals of cost and records the
-- call's latency, provider, prompt version, whether the picture went, and a failure reason; a bad value is left out.
begin;
select plan(19);

select tests.create_user('atq_a') as a \gset
select gen_random_uuid() as dev \gset
select gen_random_uuid() as img, gen_random_uuid() as pin, gen_random_uuid() as note1, gen_random_uuid() as rev1,
       gen_random_uuid() as other, gen_random_uuid() as col \gset

select tests.act_as('atq_a');
select tests.register_device(:'dev', 'web') as ignored \gset
select tests.push(:'dev', jsonb_build_array(
  tests.change('collections', :'col', '{"name": "3D Printing Ideas", "sort_key": "a"}', tests.hlc(1, :'dev')),
  tests.change('items', :'img', '{"type": "bookmark", "captured_by": "web", "source_url": "https://i.example.com/x.jpg",
    "source_domain": "i.example.com", "source_title": "x.jpg (JPEG Image, 736 × 1308 pixels) — Scaled (92%)"}',
    tests.hlc(1, :'dev')),
  tests.change('items', :'pin', '{"type": "bookmark", "captured_by": "web", "source_url": "https://www.pinterest.com/pin/1/",
    "source_domain": "pinterest.com", "source_title": "Pin on Gallary",
    "source_description": "Discover recipes, home ideas, style inspiration and other ideas to try."}', tests.hlc(1, :'dev')),
  tests.change('items', :'note1', '{"type": "note", "captured_by": "web"}', tests.hlc(1, :'dev')),
  tests.change('note_revisions', :'rev1', jsonb_build_object('item_id', :'note1', 'device_id', :'dev',
    'body_md', 'juliett doing hand thing'), tests.hlc(1, :'dev')),
  tests.change('items', :'other', '{"type": "bookmark", "captured_by": "web", "title": "Benchy boat",
    "source_url": "https://reddit.com/r/3d", "source_domain": "reddit.com"}', tests.hlc(1, :'dev')),
  tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'note1', 'collection_id', :'col',
    'added_at', now()),
    tests.hlc(2, :'dev')),
  tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'other', 'collection_id', :'col',
    'added_at', now()),
    tests.hlc(2, :'dev'))
)) as ignored \gset

select tests.act_as_postgres();

-- Helpers (5)
select is(app_private.ai_title_page_title('x.jpg (JPEG Image, 736 × 1308 pixels) — Scaled (92%)'), 'x.jpg',
  'an image viewer''s suffix is stripped');
select is(app_private.ai_title_page_title('0f3a9c1b2d4e5f60718293a4b5c6d7e8.jpg (PNG Image, 10 x 10 pixels)'), null,
  'only a hash file name left: no page title');
select is(app_private.ai_title_page_title('40280854.jpeg (JPEG Image, 600 × 800 pixels)'), null,
  'a numbered picture is no page title either');
select is(app_private.ai_title_page_title('Walnut prices climb'), 'Walnut prices climb', 'a real title is kept');
select is(app_private.ai_title_board('pinterest.com', null, null, 'Pin on Gallary'), 'Gallary',
  'Pin on <board> is the board');
select is(app_private.ai_title_board('example.com', null, null, 'Pin on Gallary'), null, 'only on Pinterest');

-- Inputs (6)
update public.items set created_at = now() - interval '5 minutes' where id in (:'img', :'pin', :'note1');
update public.note_revisions set created_at = now() - interval '10 minutes' where id = :'rev1';
select app_private.enqueue_ai_titles(now(), 200, :'a') as ignored \gset
select app_private.job_inputs(j) as i_img from app_private.jobs j where j.item_id = :'img' and j.kind = 'title' \gset
select is(:'i_img'::jsonb #>> '{item,source_title}', 'x.jpg', 'the job gets the page title without pixel sizes');
select app_private.job_inputs(j) as i_pin from app_private.jobs j where j.item_id = :'pin' and j.kind = 'title' \gset
select is(:'i_pin'::jsonb #>> '{item,board}', 'Gallary', 'a pin''s board is handed over as a board');
select ok(not (:'i_pin'::jsonb -> 'item' ? 'source_title'), 'and "Pin on Gallary" is not its page title');
select ok(not (:'i_pin'::jsonb -> 'item' ? 'source_description'), 'Pinterest''s boilerplate description is dropped');
select app_private.job_inputs(j) as i_note from app_private.jobs j where j.item_id = :'note1' and j.kind = 'title' \gset
select is(:'i_note'::jsonb -> 'member_of', jsonb_build_array(:'col'), 'the note says which collections it is in');
select is((select jsonb_agg(e) from jsonb_array_elements(:'i_note'::jsonb -> 'collections') c,
  jsonb_array_elements_text(c -> 'examples') e), '["Benchy boat"]'::jsonb,
  'examples are other items'' titles: never the note itself, never a domain');

-- previous_error on a retry (1)
update app_private.jobs set attempts = 2, last_error = 'empty_title' where item_id = :'img' and kind = 'title';
select is((select app_private.job_inputs(j) ->> 'previous_error' from app_private.jobs j
  where j.item_id = :'img' and j.kind = 'title'), 'empty_title', 'a retry knows why the last attempt failed');

-- The call log (6)
select col_type_is('public', 'assistant_calls', 'cost_usd', 'numeric(12,6)', 'cost keeps six decimals');
select app_private.ai_title_log(j, jsonb_build_object('model', 'deepseek/deepseek-v4.1-flash',
  'usage', '{"input_tokens": 1143, "output_tokens": 105, "cost_usd": 0.000079}'::jsonb,
  'meta', '{"latency_ms": 1234.4, "provider": "DeepInfra", "prompt_version": "title-2026-11-13",
            "picture_sent": true, "reason": "schema"}'::jsonb)) as call1
from app_private.jobs j where j.item_id = :'img' and j.kind = 'title' \gset
select is((select cost_usd from public.assistant_calls where id = :'call1'), 0.000079::numeric,
  'a fraction of a cent is kept');
select is((select array[latency_ms::text, provider, prompt_version, picture_sent::text, reason]
  from public.assistant_calls where id = :'call1'),
  array['1234', 'DeepInfra', 'title-2026-11-13', 'true', 'schema'], 'latency, provider, version, picture, reason');
select app_private.ai_title_log(j, jsonb_build_object('model', 'x', 'usage', '{}'::jsonb,
  'meta', '{"latency_ms": -5, "provider": 7, "picture_sent": "yes"}'::jsonb)) as call2
from app_private.jobs j where j.item_id = :'img' and j.kind = 'title' \gset
select ok((select latency_ms is null and provider is null and picture_sent is null
  from public.assistant_calls where id = :'call2'), 'bad values are left out and the call is still logged');
select app_private.ai_title_log(j, jsonb_build_object('model', 'x', 'usage', '{}'::jsonb)) as call3
from app_private.jobs j where j.item_id = :'img' and j.kind = 'title' \gset
select isnt(:'call3'::text, null, 'a call without meta logs as before');
select is((select count(*)::int from public.assistant_calls where target_id = :'img'), 3, 'three calls logged');

select * from finish();
rollback;
