-- 0039 (WP-10.55; the user, 2026-11-13: "do something like this for things we saved to read. you can use ai / tools
-- to have it extract the name, author, website name, min read, etc." and the table of features: smart bookmarking,
-- the reading card, read later / mark as read).
--
-- What a saved page says it is, for its face (a reading card, a book cover, a poster, a recipe card):
--   items.source_kind          article | recipe | product | book | movie | video | music, or null (no kind known)
--   items.source_kind_by       who set it: page (the page's own JSON-LD or og:type), ai (the model's guess, only when
--                              the page said nothing) or user (the user's choice, which nothing overwrites)
--   items.source_author        the author or maker, as the page names them (at most 120 characters)
--   items.source_published_at  when the page says it was published
--   items.source_section       its section ("Culture"), at most 60 characters
--   items.source_facts         a small object: minutes, word_count, ingredients, yield, isbn, year (at most 2 KB)
-- and the user's reading state:
--   items.read_at              when the user marked it read; null is unread. Read later lists reading items that
--                              are unread.
-- All client-writable at create and later, last-writer-wins, like the other source_* columns (0023). A purge nulls
-- the text and the facts with the other content columns. Additive: nothing is dropped or rewritten.

alter table public.items add column source_kind text
  constraint items_source_kind_check check (
    source_kind is null or source_kind in ('article', 'recipe', 'product', 'book', 'movie', 'video', 'music'));
alter table public.items add column source_kind_by text
  constraint items_source_kind_by_check check (source_kind_by is null or source_kind_by in ('page', 'ai', 'user'));
alter table public.items add column source_author text
  constraint items_source_author_check check (source_author is null or char_length(source_author) <= 120);
alter table public.items add column source_published_at timestamptz;
alter table public.items add column source_section text
  constraint items_source_section_check check (source_section is null or char_length(source_section) <= 60);
alter table public.items add column source_facts jsonb
  constraint items_source_facts_check check (
    source_facts is null or (jsonb_typeof(source_facts) = 'object' and octet_length(source_facts::text) <= 2048));
alter table public.items add column read_at timestamptz;

comment on column public.items.source_kind is
  'What the saved page is (WP-10.55): article, recipe, product, book, movie, video or music.';
comment on column public.items.source_kind_by is
  'Who set source_kind: page (its JSON-LD or og:type), ai (a guess when the page said nothing) or user.';
comment on column public.items.source_facts is
  'The page''s own details (WP-10.55): minutes, word_count, ingredients, yield, isbn, year.';
comment on column public.items.read_at is 'When the user marked the item read (WP-10.55); null is unread.';

-- ---------------------------------------------------------------------------------------------
-- Entity catalog
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0038;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'items' then jsonb_set(app_private.entity_spec_0038(p_entity), '{write}',
      (app_private.entity_spec_0038(p_entity) -> 'write')
        || '["source_kind", "source_kind_by", "source_author", "source_published_at", "source_section",
             "source_facts", "read_at"]'::jsonb)
    else app_private.entity_spec_0038(p_entity)
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- Purge
-- ---------------------------------------------------------------------------------------------

alter function app_private.purge_item(uuid, uuid, text) rename to purge_item_0024;

-- 02 §7: a purge nulls the content columns; purge_item_0024 writes the tombstone (its seq is the ack).
create function app_private.purge_item(p_uid uuid, p_item_id uuid, p_actor text) returns bigint
language plpgsql
set search_path = ''
as $$
begin
  update public.items i set source_kind = null, source_kind_by = null, source_author = null,
    source_published_at = null, source_section = null, source_facts = null, read_at = null
  where i.user_id = p_uid and i.id = p_item_id;
  return app_private.purge_item_0024(p_uid, p_item_id, p_actor);
end;
$$;

revoke all on function app_private.entity_spec_0038(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item_0024(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item(uuid, uuid, text) from public, anon, authenticated, service_role;
