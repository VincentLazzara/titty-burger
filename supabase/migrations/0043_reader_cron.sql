-- 0043 (WP-10.56; the user, 2026-11-13: reader view "no ads, recipes from JSON-LD"). Reader view without the Python
-- worker (hosted): every minute, when an archive message is visible, reader_tick POSTs {} to the Edge Function reader
-- through pg_net with the shared-secret header. The function claims archive jobs and completes them with the same
-- outputs the worker writes (article_image and article_html assets, the reading_content row). URL and secret come from
-- Vault (reader_url, reader_secret), as for ai_titles_tick (0033); without them nothing is posted (the local stack).
-- Additive: a new function and a cron job.

create function app_private.reader_tick(p_now timestamptz default now()) returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (select 1 from pgmq.q_archive q where q.vt <= p_now) then
    return null;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'reader_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'reader_secret';
  if v_url is null or v_secret is null then
    raise log 'reader_tick: reader_url or reader_secret is not in Vault; nothing sent';
    return null;
  end if;
  return net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-reader-secret', v_secret),
    timeout_milliseconds := 60000);
end;
$$;

revoke all on function app_private.reader_tick(timestamptz) from public, anon, authenticated, service_role;

select cron.schedule('saver-reader', '* * * * *', 'select app_private.reader_tick(now())');
