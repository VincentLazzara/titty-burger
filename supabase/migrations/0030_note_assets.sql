-- Notes as notebooks (WP-10.25, spec Rev 11 LIB-17, ADR-0017, docs/dev-plan/07 §5 and R-32): a note's pictures
-- and sketches are assets of its item, referenced from items.body_md as Markdown:
--   ![Photo](saver-asset:<asset id>)                              a picture: role note_image, bucket originals
--   ![Sketch](saver-asset:<png id> "saver-sketch:<json id>")      a sketch: role sketch (a 2x PNG for every reader)
--                                                                 and role sketch_data (its strokes as JSON), both
--                                                                 in bucket derived
-- A picture is the user's own bytes, so it lives with the other originals; a sketch's PNG and JSON are made by the
-- client from what the user drew. Editing a sketch writes a new PNG and JSON and rewrites its line; deleting a line
-- leaves its asset until the item is purged (the purge removes every asset of the item, as for any other role).
-- Clients that do not know the roles ignore them: SaverCore's AssetRole and the extension's roles are open sets.

alter table public.assets drop constraint assets_role_check;
alter table public.assets add constraint assets_role_check check (role in (
  'original', 'screenshot', 'thumbnail', 'polished', 'article_image', 'article_html', 'transcript', 'snapshot',
  'preview', 'icon', 'note_image', 'sketch', 'sketch_data'));

alter table public.assets drop constraint assets_bucket_role_check;
alter table public.assets add constraint assets_bucket_role_check check (
  bucket = case when role in ('original', 'screenshot', 'snapshot', 'note_image') then 'originals' else 'derived' end);
