-- pgtap:reader_tick (0043): the reader Edge Function's cron. reader_tick posts {} with the shared secret only when an
-- archive message is visible and Vault holds reader_url and reader_secret; otherwise nothing is queued.
begin;
select plan(5);

select is((select schedule || ' ' || command from cron.job where jobname = 'saver-reader'),
  '* * * * * select app_private.reader_tick(now())', 'the cron job runs reader_tick every minute');

delete from vault.secrets where name in ('reader_url', 'reader_secret');
select count(*) as queued0 from net.http_request_queue \gset
select vault.create_secret('http://reader.mock/functions/v1/reader', 'reader_url') as ignored \gset
select vault.create_secret('mock-reader-secret', 'reader_secret') as ignored \gset

-- No visible archive message: nothing is posted.
select is(app_private.reader_tick(now() - interval '100 years'), null, 'no visible archive message: nothing is posted');

select pgmq.send('archive', '{"job_id": "00000000-0000-0000-0000-000000000000"}'::jsonb) as ignored \gset
select app_private.reader_tick(now() + interval '1 minute') as req \gset
select is(
  (select array[url, headers ->> 'x-reader-secret', convert_from(body, 'utf8')::jsonb::text]
   from net.http_request_queue where id = :'req'),
  array['http://reader.mock/functions/v1/reader', 'mock-reader-secret', '{}'],
  'a waiting archive message posts {} to reader with the shared secret');

delete from vault.secrets where name in ('reader_url', 'reader_secret');
select count(*) as queued1 from net.http_request_queue \gset
select is(app_private.reader_tick(now() + interval '1 minute'), null, 'without the Vault URL and secret nothing is posted');
select is((select count(*) from net.http_request_queue), :'queued1'::bigint, 'and no request is queued');

select * from finish();
rollback;
