-- pgtap:harness (WP-0.3): the helpers from 000-helpers.sql and the local extensions.
begin;
select plan(30);

-- Extensions the schema needs (WP-0.4 creates them) and pgTAP on the local stack.
select ok(
  (select count(*) = 4 from pg_available_extensions
   where name in ('pgmq', 'pg_cron', 'pg_net', 'uuid-ossp')),
  'pgmq, pg_cron, pg_net and uuid-ossp are available'
);
select has_extension('extensions', 'pgtap', 'pgTAP is installed in schema extensions');

-- Users
select tests.create_user('alice') as alice \gset
select 'bob-' || left(gen_random_uuid()::text, 8) || '@saver.test' as bob_email \gset
select tests.create_user('bob', :'bob_email', 'bob-password') as bob \gset
select isnt(:'alice'::uuid, :'bob'::uuid, 'create_user returns a new id for each user');
select is(tests.user_id('alice'), :'alice'::uuid, 'user_id finds a user by identifier');
select matches(
  (select email from auth.users where id = :'alice'),
  '^alice-[0-9a-f]{8}@saver\.test$',
  'the default email is unique per call'
);
select is(
  (select email from auth.users where id = :'bob'), :'bob_email', 'an explicit email is kept'
);
select ok(
  (select encrypted_password = extensions.crypt('bob-password', encrypted_password)
   from auth.users where id = :'bob'),
  'a password is stored as a bcrypt hash'
);
select is(
  (select provider from auth.identities where user_id = :'bob'), 'email',
  'create_user adds an email identity'
);
select throws_ok(
  $$select tests.user_id('nobody')$$, 'P0001', 'tests.user_id: no test user "nobody"',
  'user_id rejects an unknown identifier'
);

-- act_as: authenticated user
select tests.act_as('alice');
select is(current_user::text, 'authenticated', 'act_as switches to role authenticated');
select is(auth.uid(), :'alice'::uuid, 'act_as sets auth.uid()');
select is(auth.role(), 'authenticated', 'act_as sets auth.role()');
select is(auth.jwt() ->> 'aud', 'authenticated', 'act_as sets JWT claims');
select throws_ok(
  'select count(*) from auth.users', '42501', null, 'the user role has no access to auth.users'
);

select tests.act_as('bob');
select is(auth.uid(), :'bob'::uuid, 'act_as switches from one user to another');
select is(auth.jwt() ->> 'email', :'bob_email', 'the email claim matches the user');

select tests.act_as(:'alice'::uuid, '{"aal": "aal2"}');
select is(auth.uid(), :'alice'::uuid, 'act_as accepts a user id');
select is(auth.jwt() ->> 'aal', 'aal2', 'act_as merges extra claims');

select tests.create_user('carol') as carol \gset
select isnt(:'carol'::uuid, null, 'create_user works while acting as a user');

-- act_as_anon
select tests.act_as_anon();
select is(current_user::text, 'anon', 'act_as_anon switches to role anon');
select is(auth.uid(), null, 'anon has no auth.uid()');
select is(auth.role(), 'anon', 'act_as_anon sets auth.role()');

select tests.act_as('alice');
select is(auth.uid(), :'alice'::uuid, 'act_as works after act_as_anon');

-- act_as_service_role
select tests.act_as_service_role();
select is(current_user::text, 'service_role', 'act_as_service_role switches to role service_role');
select is(auth.role(), 'service_role', 'act_as_service_role sets auth.role()');
select is(auth.uid(), null, 'service_role has no auth.uid()');

-- act_as_postgres
select tests.act_as_postgres();
select is(current_user::text, 'postgres', 'act_as_postgres returns to the session user');
select is(auth.uid(), null, 'act_as_postgres clears auth.uid()');
select ok(auth.jwt() is null, 'act_as_postgres clears the JWT claims');
select is(
  (select count(*)::int from auth.users where id in (:'alice', :'bob', :'carol')), 3,
  'postgres reads every test user'
);

select * from finish();
rollback;
