-- pgtap:page_facts (WP-10.55, 0039): what a saved page says it is and the user's reading state. items.source_kind,
-- source_kind_by, source_author, source_published_at, source_section, source_facts and read_at are client-writable
-- at create and later, last-writer-wins; an unknown kind, an over-long author or section and facts that are not a
-- small object are refused and leave the stored value; a pull carries them; a purge nulls them.
begin;
select plan(14);

select tests.create_user('pf_a') as a \gset
select gen_random_uuid() as dev \gset
select gen_random_uuid() as page, gen_random_uuid() as recipe \gset

select tests.act_as('pf_a');
select tests.register_device(:'dev', 'web') as ignored \gset

-- Schema (1)
select tests.act_as_postgres();
select ok((select array_agg(w) from jsonb_array_elements_text(app_private.entity_spec('items') -> 'write') w)
  @> array['source_kind', 'source_kind_by', 'source_author', 'source_published_at', 'source_section', 'source_facts',
  'read_at'], 'clients write the seven fields');
select tests.act_as('pf_a');

-- Create and later writes (4)
select tests.push1(:'dev', tests.change('items', :'page', jsonb_build_object('type', 'bookmark',
  'captured_by', 'web', 'source_url', 'https://example.com/museum', 'source_domain', 'example.com',
  'source_kind', 'article', 'source_kind_by', 'page', 'source_author', 'Jane Doe',
  'source_published_at', '2026-10-01T13:00:00Z', 'source_section', 'Culture',
  'source_facts', '{"minutes": 10, "word_count": 2300}'::jsonb), tests.hlc(1, :'dev'))) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'a page save writes the facts on create');
select is((select array[source_kind, source_kind_by, source_author, source_section] from public.items
  where id = :'page'), array['article', 'page', 'Jane Doe', 'Culture'], 'the facts are stored');
select tests.push1(:'dev', tests.change('items', :'recipe', '{"type": "bookmark", "captured_by": "web",
  "source_url": "https://example.com/bread"}', tests.hlc(1, :'dev'))) as ignored \gset
select is(tests.push1(:'dev', tests.change('items', :'recipe', '{"source_kind": "recipe", "source_kind_by": "page",
  "source_facts": {"minutes": 75, "ingredients": 3, "yield": "4 servings"}}', tests.hlc(2, :'dev'))) ->> 'status',
  'applied', 'an older save gets its facts later');
select is(tests.push1(:'dev', tests.change('items', :'page', jsonb_build_object('read_at', now()),
  tests.hlc(3, :'dev'))) ->> 'status', 'applied', 'Mark as read writes read_at');

-- Last-writer-wins (2)
select tests.push1(:'dev', tests.change('items', :'page', '{"source_kind": "book", "source_kind_by": "user"}',
  tests.hlc(5, :'dev'))) as ignored \gset
select tests.push1(:'dev', tests.change('items', :'page', '{"source_kind": "article", "source_kind_by": "ai"}',
  tests.hlc(4, :'dev'))) as ignored \gset
select is((select array[source_kind, source_kind_by] from public.items where id = :'page'), array['book', 'user'],
  'the newer kind wins');
select tests.push1(:'dev', tests.change('items', :'page', '{"read_at": null}', tests.hlc(6, :'dev'))) as ignored \gset
select ok((select read_at is null from public.items where id = :'page'), 'Mark as unread clears it');

-- Checks (6)
select is(tests.push1(:'dev', tests.change('items', :'page', '{"source_kind": "podcast"}', tests.hlc(7, :'dev')))
  ->> 'status', 'invalid', 'an unknown kind is refused');
select is(tests.push1(:'dev', tests.change('items', :'page', '{"source_kind_by": "guess"}', tests.hlc(7, :'dev')))
  ->> 'status', 'invalid', 'an unknown setter is refused');
select is(tests.push1(:'dev', tests.change('items', :'page', jsonb_build_object('source_author', repeat('n', 121)),
  tests.hlc(7, :'dev'))) ->> 'status', 'invalid', 'an author over 120 characters is refused');
select is(tests.push1(:'dev', tests.change('items', :'page', jsonb_build_object('source_section', repeat('n', 61)),
  tests.hlc(7, :'dev'))) ->> 'status', 'invalid', 'a section over 60 characters is refused');
select is(tests.push1(:'dev', tests.change('items', :'page', '{"source_facts": [1, 2]}', tests.hlc(7, :'dev')))
  ->> 'status', 'invalid', 'facts that are not an object are refused');
select is((select array[source_kind, source_author, source_section] from public.items where id = :'page'),
  array['book', 'Jane Doe', 'Culture'], 'refused values leave the stored ones');

-- Purge (1)
select tests.push1(:'dev', tests.change('items', :'page', null, tests.hlc(9, :'dev'), 'purge')) as ignored \gset
select tests.act_as_postgres();
select ok((select source_kind is null and source_kind_by is null and source_author is null
  and source_published_at is null and source_section is null and source_facts is null and read_at is null
  from public.items where id = :'page'), 'a purge nulls them');

select * from finish();
rollback;
