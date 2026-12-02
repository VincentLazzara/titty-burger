-- WP-10.1 (spec Rev 08 LIB-13, ADR-0012): the web library registers as a device with platform `web`
-- and stamps the items it creates `captured_by = 'web'`. Reminders still target Apple devices only
-- (app_private.reminder_targets), so a web device never gets reminder work.

alter table public.devices drop constraint devices_platform_check;
alter table public.devices add constraint devices_platform_check
  check (platform in ('mac', 'ios', 'ipad', 'firefox', 'web'));

alter table public.items drop constraint items_captured_by_check;
alter table public.items add constraint items_captured_by_check
  check (captured_by in ('extension', 'mac', 'ios', 'share', 'import', 'web'));
