-- pgtap:search (WP-2.7, LIB-07): the search RPC finds the caller's items by title, notes, source and link,
-- tags, article text and transcript; words match as prefixes and may match in different fields; Trash only
-- when asked, purged items never; type, collection and date filters combine; results are the caller's only.
begin;
select plan(29);

select tests.create_user('se_a') as a \gset
select tests.create_user('se_b') as b \gset
select tests.create_user('se_c') as c \gset
select (select email from auth.users where id = :'c') as email_c \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as table_item, gen_random_uuid() as lamp, gen_random_uuid() as note, gen_random_uuid() as link,
       gen_random_uuid() as tagged, gen_random_uuid() as article, gen_random_uuid() as video, gen_random_uuid() as bowl,
       gen_random_uuid() as gone, gen_random_uuid() as room, gen_random_uuid() as corner, gen_random_uuid() as other,
       gen_random_uuid() as rev, gen_random_uuid() as b_item, gen_random_uuid() as b_coll \gset

-- The item ids of a search as A (or the current user), in result order.
create function pg_temp.ids(p jsonb) returns uuid[]
language sql
as $$
  select coalesce(array_agg((r ->> 'item_id')::uuid order by n), '{}')
  from jsonb_array_elements(public.search(jsonb_build_object('protocol_version', 1) || p) -> 'results')
    with ordinality x(r, n)
$$;
-- The matched fields of one item in a search.
create function pg_temp.matched(p_query text, p_item uuid) returns text[]
language sql
as $$
  select array(select jsonb_array_elements_text(r -> 'matched') order by 1)
  from jsonb_array_elements(public.search(jsonb_build_object('protocol_version', 1, 'query', p_query)) -> 'results') r
  where (r ->> 'item_id')::uuid = p_item
$$;
create function pg_temp.state(p jsonb) returns text
language plpgsql
as $$
begin
  perform public.search(p);
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
grant execute on function pg_temp.ids(jsonb) to authenticated;
grant execute on function pg_temp.matched(text, uuid) to authenticated;
grant execute on function pg_temp.state(jsonb) to authenticated;

-- A's library: one item per searchable field, a Trash item, a purged item and a nested collection.
select tests.act_as('se_a');
select tests.register_device(:'dev_a', 'mac') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'table_item', '{"type": "image", "captured_by": "mac", "title": "Walnut side table"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'lamp', '{"type": "image", "captured_by": "mac", "title": "Walnut lamp"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'note', '{"type": "note", "captured_by": "mac"}', tests.hlc(1, :'dev_a')),
  tests.change('note_revisions', :'rev', jsonb_build_object('item_id', :'note', 'device_id', :'dev_a',
    'body_md', 'Remember the **kitchen** shelf'), tests.hlc(1, :'dev_a')),
  tests.change('items', :'link', '{"type": "bookmark", "captured_by": "extension", "source_title": "Oak Chair | Shop",
    "source_url": "https://shop.example.com/products/rattan-chair?id=7", "source_domain": "shop.example.com"}',
    tests.hlc(1, :'dev_a')),
  tests.change('items', :'tagged', '{"type": "image", "captured_by": "mac", "title": "Sideboard"}', tests.hlc(1, :'dev_a')),
  tests.change('item_tags', gen_random_uuid(), jsonb_build_object('item_id', :'tagged', 'tag', 'Mid Century', 'source', 'user',
    'added_at', now()), tests.hlc(1, :'dev_a')),
  tests.change('item_tags', gen_random_uuid(), jsonb_build_object('item_id', :'table_item', 'tag', 'Bedroom', 'source', 'user',
    'added_at', now()), tests.hlc(1, :'dev_a')),
  tests.change('items', :'article', '{"type": "article", "captured_by": "extension", "title": "Housing"}', tests.hlc(1, :'dev_a')),
  tests.change('reading_content', :'article', '{"state": "link_saved"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'video', '{"type": "video", "captured_by": "extension", "title": "Restoration"}', tests.hlc(1, :'dev_a')),
  tests.change('transcripts', :'video', '{"state": "queued"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'bowl', '{"type": "image", "captured_by": "mac", "title": "Walnut bowl"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'bowl', null, tests.hlc(2, :'dev_a'), 'delete'),
  tests.change('items', :'gone', '{"type": "image", "captured_by": "mac", "title": "Walnut crate"}', tests.hlc(1, :'dev_a')),
  tests.change('items', :'gone', null, null, 'purge'),
  tests.change('collections', :'room', '{"name": "Room", "sort_key": "a0"}', tests.hlc(1, :'dev_a')),
  tests.change('collections', :'corner', jsonb_build_object('name', 'Corner', 'sort_key', 'a0', 'parent_id', :'room'),
    tests.hlc(1, :'dev_a')),
  tests.change('collections', :'other', '{"name": "Other", "sort_key": "a1"}', tests.hlc(1, :'dev_a')),
  tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'table_item', 'collection_id', :'corner',
    'added_at', now()), tests.hlc(1, :'dev_a')))) -> 'acks' as acks \gset
select is(
  (select count(*) from jsonb_array_elements(:'acks'::jsonb) a where a ->> 'status' <> 'applied'), 0::bigint,
  'A''s library is applied');

-- B has the same words; C deletes its account.
select tests.act_as('se_b');
select tests.register_device(:'dev_b', 'mac') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', :'b_item', '{"type": "article", "captured_by": "mac", "title": "Walnut kitchen"}', tests.hlc(1, :'dev_b')),
  tests.change('reading_content', :'b_item', '{"state": "link_saved"}', tests.hlc(1, :'dev_b')),
  tests.change('item_tags', gen_random_uuid(), jsonb_build_object('item_id', :'b_item', 'tag', 'mid century', 'source', 'user',
    'added_at', now()), tests.hlc(1, :'dev_b')),
  tests.change('collections', :'b_coll', '{"name": "B room", "sort_key": "a0"}', tests.hlc(1, :'dev_b')),
  tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'b_item', 'collection_id', :'b_coll',
    'added_at', now()), tests.hlc(1, :'dev_b')))) as ignored \gset

-- Server-only text (the archive and transcribe workers write it) and creation times one day apart.
select tests.act_as_postgres();
update public.reading_content set content_text = 'Brutalist concrete housing estates of the sixties' where id = :'article';
update public.reading_content set content_text = 'brutalist sideboard teak' where id = :'b_item';
update public.transcripts set "text" = 'today we restore a teak sideboard' where id = :'video';
update public.items set created_at = now() - interval '3 days' where id = :'table_item';
update public.items set created_at = now() - interval '2 days' where id = :'lamp';
update public.items set created_at = now() - interval '1 day' where id = :'video';

-- ---------------------------------------------------------------------------------------------
-- Each field (8)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('se_a');
select is(pg_temp.ids('{"query": "walnut"}'), array[:'lamp', :'table_item']::uuid[],
  'title: live items only, newest first; Trash and purged items do not match');
select is(pg_temp.matched('walnut', :'table_item'), array['title'], 'a title match is reported as title');
select is(pg_temp.matched('kitchen', :'note'), array['notes'], 'notes (the note body) match');
select is(pg_temp.matched('oak', :'link'), array['source'], 'the source title matches');
select is(pg_temp.ids('{"query": "rattan"}'), array[:'link']::uuid[], 'a word of the link matches');
select is(pg_temp.ids('{"query": "example.com"}'), array[:'link']::uuid[], 'the source site matches');
select is(pg_temp.matched('mid cent', :'tagged'), array['tags'], 'tags match word by word, as prefixes');
select is(pg_temp.matched('brutal', :'article'), array['article'], 'article text matches');

-- ---------------------------------------------------------------------------------------------
-- Words, Trash, filters and limits (15)
-- ---------------------------------------------------------------------------------------------

select is(pg_temp.matched('TEAK', :'video'), array['transcript'], 'transcript text matches, in any case');
select is(pg_temp.ids('{"query": "sideboard"}'), array[:'tagged', :'video']::uuid[],
  'one word can match a title on one item and a transcript on another');
select is(pg_temp.matched('walnut bedroom', :'table_item'), array['tags', 'title'],
  'words may match in different fields of one item');
select is(pg_temp.ids('{"query": "walnut kitchen"}'), '{}'::uuid[], 'every word must match the item');
select is(pg_temp.ids('{"query": "walnut", "trash": true}'), array[:'bowl']::uuid[], 'trash: true searches Trash only');
select is(pg_temp.ids('{"query": "walnut", "types": ["note", "image"]}'), array[:'lamp', :'table_item']::uuid[],
  'a type filter keeps the listed types');
select is(pg_temp.ids('{"query": "walnut", "types": ["note"]}'), '{}'::uuid[], 'and drops the others');
select is(pg_temp.ids(jsonb_build_object('query', 'walnut', 'collection_id', :'room')), array[:'table_item']::uuid[],
  'a collection filter includes its subcollections');
select is(pg_temp.ids(jsonb_build_object('query', 'walnut', 'collection_id', :'other')), '{}'::uuid[],
  'items of other collections do not match');
select is(pg_temp.ids(jsonb_build_object('query', 'walnut', 'created_from', now() - interval '50 hours',
  'created_to', now())), array[:'lamp']::uuid[], 'created_from is inclusive, created_to exclusive');
select is(pg_temp.ids(jsonb_build_object('query', 'walnut', 'types', jsonb_build_array('image'), 'collection_id', :'room',
  'created_from', now() - interval '50 hours')), '{}'::uuid[], 'filters combine');
select results_eq(
  $$select jsonb_array_length(r -> 'results'), (r ->> 'truncated')::boolean
    from (select public.search('{"protocol_version": 1, "query": "walnut", "limit": 1}') r) x$$,
  $$values (1, true)$$, 'limit cuts the results and sets truncated');
select results_eq(
  $$select r -> 'results', (r ->> 'truncated')::boolean, (r ->> 'upgrade_required')::boolean, r ? 'server_time'
    from (select public.search('{"protocol_version": 1, "query": " !? "}') r) x$$,
  $$values ('[]'::jsonb, false, false, true)$$, 'a query without words matches nothing');
select is(
  array[pg_temp.state('{"protocol_version": 1}'), pg_temp.state('{"protocol_version": 1, "query": "a", "types": "note"}'),
        pg_temp.state('{"protocol_version": 1, "query": "a", "collection_id": "x"}'),
        pg_temp.state('{"protocol_version": 1, "query": "a", "created_from": "yesterday-ish"}'),
        pg_temp.state('{"protocol_version": 1, "query": "a", "trash": "yes"}'),
        pg_temp.state(jsonb_build_object('protocol_version', 1, 'query', repeat('a', 1001)))],
  array_fill('22023'::text, array[6]), 'malformed requests raise 22023');
select results_eq(
  $$select (r ->> 'upgrade_required')::boolean, r -> 'results' from (select public.search('{"query": "walnut"}') r) x$$,
  $$values (true, '[]'::jsonb)$$, 'a request without protocol_version needs an upgrade');

-- ---------------------------------------------------------------------------------------------
-- Owner only (5)
-- ---------------------------------------------------------------------------------------------

select is(pg_temp.ids('{"query": "brutalist"}'), array[:'article']::uuid[], 'A finds only A''s article text');
select is(pg_temp.ids('{"query": "mid century"}'), array[:'tagged']::uuid[], 'A finds only A''s tags');
select tests.act_as('se_b');
select is(pg_temp.ids('{"query": "walnut"}'), array[:'b_item']::uuid[], 'B finds only B''s items');
select is(pg_temp.ids(jsonb_build_object('query', 'walnut', 'collection_id', :'room')), '{}'::uuid[],
  'A''s collection id gives B nothing');
select tests.act_as('se_c');
select public.delete_account(jsonb_build_object('protocol_version', 1, 'confirm_email', :'email_c')) as ignored \gset
select results_eq(
  $$select r ->> 'status', r -> 'results' from (select public.search('{"protocol_version": 1, "query": "walnut"}') r) x$$,
  $$values ('account_deleted'::text, '[]'::jsonb)$$, 'after delete_account, search answers account_deleted');

select * from finish();
rollback;
