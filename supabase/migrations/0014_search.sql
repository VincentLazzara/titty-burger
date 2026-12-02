-- Server full-text search (WP-2.7, LIB-07, docs/dev-plan/02 RPC catalog): the client RPC search. It reads
-- titles, notes, sources and links, tags, article text and transcripts of the caller's items. Clients merge
-- the result with their local FTS by item id. Read-only: no user lock, no change_log entry.

-- items.search also holds the words of source_domain and source_url. The simple parser keeps a host or a URL
-- as one token, so "walnut" in ".../walnut-table" did not match; the local FTS (unicode61) splits there.
drop index public.items_search_idx;
alter table public.items drop column search;
alter table public.items add column search tsvector generated always as (
  setweight(to_tsvector('simple'::regconfig, coalesce(title, '')), 'A')
  || setweight(to_tsvector('simple'::regconfig, coalesce(source_title, '')), 'B')
  || setweight(to_tsvector('simple'::regconfig, coalesce(body_md, '')), 'C')
  || setweight(to_tsvector('simple'::regconfig,
       coalesce(source_domain, '') || ' ' || coalesce(source_url, '') || ' '
       || regexp_replace(coalesce(source_domain, '') || ' ' || coalesce(source_url, ''), '[^[:alnum:]]+', ' ', 'g')),
     'D')
) stored;
create index items_search_idx on public.items using gin (search);

-- The words of a query: lower case, split at every character that is not a letter or digit (as the local
-- unicode61 tokenizer splits), without repeats, in order, at most 16.
create function app_private.search_words(p_query text) returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(w order by n), '{}') from (
    select w, min(n) as n
    from regexp_split_to_table(lower(coalesce(p_query, '')), '[^[:alnum:]]+') with ordinality s(w, n)
    where w <> ''
    group by w
    order by min(n)
    limit 16
  ) words
$$;

-- One tsquery that matches any of the words as a prefix; p_weights limits it to those weights of items.search
-- ('A' title, 'B' and 'D' source, 'C' notes).
create function app_private.search_any(p_words text[], p_weights text default '') returns tsquery
language sql
immutable
set search_path = ''
as $$
  select to_tsquery('simple'::regconfig, string_agg(quote_literal(w) || ':*' || p_weights, ' | '))
  from unnest(p_words) w
$$;

create function app_private.search_time(p jsonb, p_key text) returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  if p -> p_key is null or p -> p_key = 'null'::jsonb then
    return null;
  end if;
  if jsonb_typeof(p -> p_key) <> 'string' then
    raise exception '% must be an ISO 8601 time', p_key using errcode = '22023';
  end if;
  return (p ->> p_key)::timestamptz;
exception when invalid_datetime_format or datetime_field_overflow then
  raise exception '% must be an ISO 8601 time', p_key using errcode = '22023';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- search
-- p: {protocol_version, query, trash, types, collection_id, created_from, created_to, limit}
--   query: every word must match the start of a word in some field of the item (title, notes, source title,
--   domain or link, tags, article text, transcript); words may match in different fields. trash: true
--   searches Trash instead of live items; purged items never match. types: item types, any of them.
--   collection_id: the collection or one of its subcollections (live memberships). created_from (inclusive)
--   and created_to (exclusive) filter items.created_at. limit: default 200, at most 1000.
-- returns: {results: [{item_id, matched: [title | notes | source | tags | article | transcript]}], truncated,
--           upgrade_required, server_time}. Newest item first. matched lists the fields where a word matched.
-- ---------------------------------------------------------------------------------------------

create function public.search(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_words text[];
  v_trash boolean;
  v_types text[];
  v_collection uuid;
  v_from timestamptz;
  v_to timestamptz;
  v_limit int;
  v_any tsquery;
  v_results jsonb;
  v_count int;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('results', '[]'::jsonb, 'truncated', false);
  end if;
  if jsonb_typeof(p -> 'query') is distinct from 'string' then
    raise exception 'query must be a string' using errcode = '22023';
  end if;
  if length(p ->> 'query') > 1000 then
    raise exception 'query is longer than 1000 characters' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p -> 'trash'), 'null') not in ('boolean', 'null') then
    raise exception 'trash must be a boolean' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p -> 'types'), 'null') not in ('array', 'null')
     or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p -> 'types') = 'array' then p -> 'types'
                                                    else '[]' end) t where jsonb_typeof(t) <> 'string') then
    raise exception 'types must be an array of strings' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p -> 'collection_id'), 'null') not in ('string', 'null')
     or (jsonb_typeof(p -> 'collection_id') = 'string' and app_private.try_uuid(p ->> 'collection_id') is null) then
    raise exception 'collection_id must be a uuid' using errcode = '22023';
  end if;

  v_words := app_private.search_words(p ->> 'query');
  v_trash := coalesce((p ->> 'trash')::boolean, false);
  v_types := case when jsonb_typeof(p -> 'types') = 'array'
                  then array(select jsonb_array_elements_text(p -> 'types')) end;
  v_collection := app_private.try_uuid(p ->> 'collection_id');
  v_from := app_private.search_time(p, 'created_from');
  v_to := app_private.search_time(p, 'created_to');
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 200), 1), 1000);

  if cardinality(v_words) = 0 then
    return jsonb_build_object('results', '[]'::jsonb, 'truncated', false, 'upgrade_required', false,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  v_any := app_private.search_any(v_words);

  -- One GIN lookup per word and source; an item matches when every word hit one of its fields.
  with words as (
    select n, to_tsquery('simple'::regconfig, quote_literal(w) || ':*') as q
    from unnest(v_words) with ordinality u(w, n)
  ), hits as (
    select x.n, i.id as item_id from words x join public.items i on i.user_id = v_uid and i.search @@ x.q
    union all
    select x.n, g.item_id from words x join public.item_tags g
      on g.user_id = v_uid and g.deleted_at is null and to_tsvector('simple'::regconfig, g.tag_norm) @@ x.q
    union all
    select x.n, r.id from words x join public.reading_content r
      on r.user_id = v_uid and r.deleted_at is null and r.search @@ x.q
    union all
    select x.n, s.id from words x join public.transcripts s
      on s.user_id = v_uid and s.deleted_at is null and s.search @@ x.q
  ), matched as (
    select item_id from hits group by item_id having count(distinct n) = cardinality(v_words)
  ), found as (
    select i.id, i.created_at, i.search from matched m
    join public.items i on i.user_id = v_uid and i.id = m.item_id
    where i.purged_at is null
      and (i.deleted_at is not null) = v_trash
      and (v_types is null or i.type = any(v_types))
      and (v_from is null or i.created_at >= v_from)
      and (v_to is null or i.created_at < v_to)
      and (v_collection is null or exists (
        select 1 from public.item_collections ic
        join public.collections c on c.user_id = ic.user_id and c.id = ic.collection_id
        where ic.user_id = v_uid and ic.item_id = i.id and ic.deleted_at is null and c.deleted_at is null
          and (c.id = v_collection or c.parent_id = v_collection)))
    order by i.created_at desc, i.id desc
    limit v_limit + 1
  ), page as (
    select * from found order by created_at desc, id desc limit v_limit
  )
  select (select count(*) from found),
    coalesce(jsonb_agg(jsonb_build_object('item_id', f.id, 'matched', to_jsonb(array_remove(array[
      case when f.search @@ app_private.search_any(v_words, 'A') then 'title' end,
      case when f.search @@ app_private.search_any(v_words, 'C') then 'notes' end,
      case when f.search @@ app_private.search_any(v_words, 'BD') then 'source' end,
      case when exists (select 1 from public.item_tags g where g.user_id = v_uid and g.item_id = f.id
                          and g.deleted_at is null and to_tsvector('simple'::regconfig, g.tag_norm) @@ v_any)
        then 'tags' end,
      case when exists (select 1 from public.reading_content r where r.user_id = v_uid and r.id = f.id
                          and r.deleted_at is null and r.search @@ v_any) then 'article' end,
      case when exists (select 1 from public.transcripts s where s.user_id = v_uid and s.id = f.id
                          and s.deleted_at is null and s.search @@ v_any) then 'transcript' end], null)))
      order by f.created_at desc, f.id desc), '[]'::jsonb)
  into v_count, v_results
  from page f;

  return jsonb_build_object('results', v_results, 'truncated', v_count > v_limit, 'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

revoke all on function app_private.search_words(text) from public, anon, authenticated, service_role;
revoke all on function app_private.search_any(text[], text) from public, anon, authenticated, service_role;
revoke all on function app_private.search_time(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.search(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.search(jsonb) to authenticated;
