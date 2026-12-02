-- Bidsquare lot pages (bidsquare.com and house sites on its platform, such as
-- bid.centralvaauctions.com) get their own listing site, `bidsquare` (user 2026-10-16;
-- tools/fixtures/listing-schema.json). Safe to run again: applied by hand on the hosted project
-- through the SQL editor before `db push` could run it.

alter table public.product_details drop constraint if exists product_details_site_check;
alter table public.product_details add constraint product_details_site_check
  check (site in ('amazon', 'hibid', 'liveauctioneers', 'proxibid', 'bidsquare', 'generic'));
