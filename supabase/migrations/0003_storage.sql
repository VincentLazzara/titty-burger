-- Storage (WP-0.4, docs/dev-plan/03). Private buckets, object path '{user_id}/{sha256}'. Clients
-- INSERT and SELECT under their own prefix only; the worker deletes through the Storage API.

insert into storage.buckets (id, name, public)
values ('originals', 'originals', false), ('derived', 'derived', false)
on conflict (id) do update set public = false;

create policy saver_objects_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('originals', 'derived')
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy saver_objects_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id in ('originals', 'derived')
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
