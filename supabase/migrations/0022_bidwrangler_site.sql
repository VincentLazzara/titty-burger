-- BidWrangler lot pages (bidwrangler.com and the houses' own sites on the platform, such as
-- bid.enlistedauctions.com; user 2026-11-07) get their own listing site, `bidwrangler`
-- (tools/fixtures/listing-schema.json).
--
-- auction_details.house_color: the house's brand color as the platform states it (`#rrggbb`, lower
-- case), written at capture. Clients show the house in it; null when the site gives none.
-- Client-writable, last-writer-wins like `house`.

alter table public.product_details drop constraint if exists product_details_site_check;
alter table public.product_details add constraint product_details_site_check
  check (site in ('amazon', 'hibid', 'liveauctioneers', 'proxibid', 'bidsquare', 'bidwrangler',
                  'generic'));

alter table public.auction_details add column house_color text
  check (house_color is null or house_color ~ '^#[0-9a-f]{6}$');

-- ---------------------------------------------------------------------------------------------
-- Entity catalog
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0021;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'auction_details' then jsonb_set(app_private.entity_spec_0021(p_entity), '{write}',
      (app_private.entity_spec_0021(p_entity) -> 'write') || '["house_color"]'::jsonb)
    else app_private.entity_spec_0021(p_entity)
  end
$$;

revoke all on function app_private.entity_spec_0021(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
