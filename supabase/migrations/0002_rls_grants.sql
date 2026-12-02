-- RLS and grants (WP-0.4). authenticated may SELECT its own rows in public and nothing else.
-- anon gets nothing. service_role keeps Supabase's default grants on public tables and bypasses RLS.
-- Writes go through SECURITY DEFINER RPCs (WP-0.5a onward), never through table privileges.

alter table public.items enable row level security;
revoke all on table public.items from public, anon, authenticated;
grant select on table public.items to authenticated;
create policy items_select_own on public.items
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.devices enable row level security;
revoke all on table public.devices from public, anon, authenticated;
grant select on table public.devices to authenticated;
create policy devices_select_own on public.devices
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.collections enable row level security;
revoke all on table public.collections from public, anon, authenticated;
grant select on table public.collections to authenticated;
create policy collections_select_own on public.collections
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.tag_rules enable row level security;
revoke all on table public.tag_rules from public, anon, authenticated;
grant select on table public.tag_rules to authenticated;
create policy tag_rules_select_own on public.tag_rules
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.assets enable row level security;
revoke all on table public.assets from public, anon, authenticated;
grant select on table public.assets to authenticated;
create policy assets_select_own on public.assets
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.item_collections enable row level security;
revoke all on table public.item_collections from public, anon, authenticated;
grant select on table public.item_collections to authenticated;
create policy item_collections_select_own on public.item_collections
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.item_tags enable row level security;
revoke all on table public.item_tags from public, anon, authenticated;
grant select on table public.item_tags to authenticated;
create policy item_tags_select_own on public.item_tags
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.note_revisions enable row level security;
revoke all on table public.note_revisions from public, anon, authenticated;
grant select on table public.note_revisions to authenticated;
create policy note_revisions_select_own on public.note_revisions
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.item_links enable row level security;
revoke all on table public.item_links from public, anon, authenticated;
grant select on table public.item_links to authenticated;
create policy item_links_select_own on public.item_links
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.product_details enable row level security;
revoke all on table public.product_details from public, anon, authenticated;
grant select on table public.product_details to authenticated;
create policy product_details_select_own on public.product_details
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.auction_details enable row level security;
revoke all on table public.auction_details from public, anon, authenticated;
grant select on table public.auction_details to authenticated;
create policy auction_details_select_own on public.auction_details
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.price_observations enable row level security;
revoke all on table public.price_observations from public, anon, authenticated;
grant select on table public.price_observations to authenticated;
create policy price_observations_select_own on public.price_observations
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.reminders enable row level security;
revoke all on table public.reminders from public, anon, authenticated;
grant select on table public.reminders to authenticated;
create policy reminders_select_own on public.reminders
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.reminder_deliveries enable row level security;
revoke all on table public.reminder_deliveries from public, anon, authenticated;
grant select on table public.reminder_deliveries to authenticated;
create policy reminder_deliveries_select_own on public.reminder_deliveries
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.reading_content enable row level security;
revoke all on table public.reading_content from public, anon, authenticated;
grant select on table public.reading_content to authenticated;
create policy reading_content_select_own on public.reading_content
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.transcripts enable row level security;
revoke all on table public.transcripts from public, anon, authenticated;
grant select on table public.transcripts to authenticated;
create policy transcripts_select_own on public.transcripts
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.user_settings enable row level security;
revoke all on table public.user_settings from public, anon, authenticated;
grant select on table public.user_settings to authenticated;
create policy user_settings_select_own on public.user_settings
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.reminder_schedule_state enable row level security;
revoke all on table public.reminder_schedule_state from public, anon, authenticated;
grant select on table public.reminder_schedule_state to authenticated;
create policy reminder_schedule_state_select_own on public.reminder_schedule_state
  for select to authenticated using (user_id = (select auth.uid()));

-- Server-only tables: RLS on, no policies, no grants.

alter table app_private.sync_counters enable row level security;
revoke all on table app_private.sync_counters from public, anon, authenticated, service_role;

alter table app_private.change_log enable row level security;
revoke all on table app_private.change_log from public, anon, authenticated, service_role;

alter table app_private.change_receipts enable row level security;
revoke all on table app_private.change_receipts from public, anon, authenticated, service_role;

alter table app_private.jobs enable row level security;
revoke all on table app_private.jobs from public, anon, authenticated, service_role;

alter table app_private.refresh_leases enable row level security;
revoke all on table app_private.refresh_leases from public, anon, authenticated, service_role;

alter table app_private.account_deletions enable row level security;
revoke all on table app_private.account_deletions from public, anon, authenticated, service_role;

alter table app_private.apns_jwt_cache enable row level security;
revoke all on table app_private.apns_jwt_cache from public, anon, authenticated, service_role;
