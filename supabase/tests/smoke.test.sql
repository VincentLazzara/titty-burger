-- Proves that pgTAP runs against the local stack (WP-0.1).
begin;
select plan(2);
select has_schema('public');
select ok(current_setting('server_version_num')::int >= 170000, 'Postgres 17 or later');
select * from finish();
rollback;
