-- pgtap:page_props_size (WP-10.16 review, 0024): page_blocks.block_props is limited by octet_length of its jsonb
-- text, which the web library computes itself (web/src/core/page/jsonb.ts). The golden pairs in
-- tools/fixtures/jsonb-text-cases.json are what this database prints for the JSON the client sends; vitest:jsonb_size
-- checks the client against the same pairs. A case whose text drifts from the database fails here.
begin;

-- psql runs this file with supabase/tests as the working directory.
\set jsonb_cases `cat ../../tools/fixtures/jsonb-text-cases.json 2>/dev/null`
select plan(1 + jsonb_array_length(coalesce(nullif(:'jsonb_cases', '')::jsonb -> 'cases', '[]')) * 2);

select ok(jsonb_array_length(nullif(:'jsonb_cases', '')::jsonb -> 'cases') > 5,
  'jsonb-text-cases.json is readable and has cases');

select is((c ->> 'json')::jsonb::text, c ->> 'text', 'jsonb text: ' || (c ->> 'name'))
from jsonb_array_elements(nullif(:'jsonb_cases', '')::jsonb -> 'cases') with ordinality t(c, n) order by n;

select is(octet_length((c ->> 'json')::jsonb::text), (c ->> 'bytes')::int, 'octet_length: ' || (c ->> 'name'))
from jsonb_array_elements(nullif(:'jsonb_cases', '')::jsonb -> 'cases') with ordinality t(c, n) order by n;

select * from finish();
rollback;
