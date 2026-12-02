-- 0041 (smart spaces): collections.rule makes a collection a smart space, one that fills itself with every item a rule
-- matches. The rule is evaluated on the device (the web library); the server only stores and syncs it, and a rule
-- writes no membership rows.
--
--   collections.rule   null (an ordinary collection) or a rule: {"v": 1, "match": "all" | "any", "when": [...]}.
--                      tools/fixtures/smart-rule-cases.json defines the shape; app_private.smart_rule_valid is the
--                      check, and the assistant-rule Edge Function's rule.ts validRule is the same check in TypeScript.
--                      Client-writable at create and later, last-writer-wins, like the collection's name. A refused
--                      rule (status invalid) leaves the stored one.
--   assistant_calls    mode rule: the assistant-rule function's call log, counted in the monthly assistant budget
--                      (assistant_month_usd counts every mode but title).
--
-- Numbers: the check compares values, not spellings. days 7.0 and 1e1 are the integers 7 and 10, and v 1.0 is 1,
-- as JavaScript reads them. A days value with a fraction too small for a JavaScript number (7.0000000000000000001) is
-- refused here; JavaScript reads it as 7, so the TypeScript check cannot see it. The web library always writes
-- canonical numbers. Additive: nothing is dropped or rewritten.

-- ---------------------------------------------------------------------------------------------
-- The rule check
-- ---------------------------------------------------------------------------------------------

create function app_private.smart_rule_valid(p_rule jsonb) returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_cond jsonb;
  v_field text;
  v_op text;
  v_val jsonb;
  v_x jsonb;
  v_s text;
  v_n numeric;
begin
  if p_rule is null or jsonb_typeof(p_rule) <> 'object' then
    return false;
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(p_rule) k) is distinct from array['match', 'v', 'when'] then
    return false;
  end if;
  if jsonb_typeof(p_rule -> 'v') <> 'number' or (p_rule -> 'v') <> '1'::jsonb then
    return false;
  end if;
  if (p_rule -> 'match') not in ('"all"'::jsonb, '"any"'::jsonb) then
    return false;
  end if;
  if jsonb_typeof(p_rule -> 'when') <> 'array' or jsonb_array_length(p_rule -> 'when') not between 1 and 8 then
    return false;
  end if;

  for v_cond in select c from jsonb_array_elements(p_rule -> 'when') c loop
    if jsonb_typeof(v_cond) <> 'object' or jsonb_typeof(v_cond -> 'field') is distinct from 'string' then
      return false;
    end if;
    if v_cond ? 'not' and jsonb_typeof(v_cond -> 'not') <> 'boolean' then
      return false;
    end if;
    v_field := v_cond ->> 'field';
    v_op := case v_field
      when 'kind' then 'in' when 'type' then 'in' when 'tag' then 'in' when 'site' then 'in'
      when 'collection' then 'in' when 'text' then 'has' when 'saved' then 'days' when 'read' then 'is'
    end;
    if v_op is null then
      return false;
    end if;
    if (select array_agg(k order by k) from jsonb_object_keys(v_cond - 'not') k)
        is distinct from (select array_agg(k order by k) from unnest(array['field', v_op]) k) then
      return false;
    end if;
    v_val := v_cond -> v_op;

    if v_op = 'in' then
      if jsonb_typeof(v_val) <> 'array' or jsonb_array_length(v_val) not between 1 and 20 then
        return false;
      end if;
      for v_x in select e from jsonb_array_elements(v_val) e loop
        if jsonb_typeof(v_x) <> 'string' then
          return false;
        end if;
        v_s := v_x #>> '{}';
        if not (case v_field
          when 'kind' then v_s in ('article', 'recipe', 'product', 'book', 'movie', 'video', 'music')
          when 'type' then v_s in ('image', 'snip', 'bookmark', 'link', 'note', 'text', 'file', 'product', 'auction',
                                   'article', 'video')
          when 'tag' then char_length(v_s) between 1 and 64 and app_private.tag_norm(v_s) = v_s
          when 'site' then char_length(v_s) <= 253
            and v_s ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
            and app_private.norm_host(v_s) is not distinct from v_s
          when 'collection' then v_s ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
          else false
        end) then
          return false;
        end if;
      end loop;
    elsif v_op = 'has' then
      if jsonb_typeof(v_val) <> 'string' or char_length(v_val #>> '{}') not between 1 and 80 then
        return false;
      end if;
    elsif v_op = 'days' then
      if jsonb_typeof(v_val) <> 'number' then
        return false;
      end if;
      v_n := (v_val #>> '{}')::numeric;
      if v_n <> trunc(v_n) or v_n not between 1 and 3650 then
        return false;
      end if;
    elsif v_op = 'is' then
      if jsonb_typeof(v_val) <> 'boolean' then
        return false;
      end if;
    end if;
  end loop;

  -- The whole rule as PostgreSQL prints jsonb (separators ', ' and ': '), in UTF-8 bytes.
  return octet_length(p_rule::text) <= 4096;
end;
$$;

comment on function app_private.smart_rule_valid(jsonb) is
  'Whether a value is a valid smart space rule (tools/fixtures/smart-rule-cases.json; assistant-rule rule.ts validRule).';

alter table public.collections add column rule jsonb
  constraint collections_rule_check check (rule is null or app_private.smart_rule_valid(rule));

comment on column public.collections.rule is
  'A smart space''s rule (smart-rule-cases.json), evaluated on the device; null is an ordinary collection.';

-- ---------------------------------------------------------------------------------------------
-- The call log: mode rule (0033's list, plus rule)
-- ---------------------------------------------------------------------------------------------

alter table public.assistant_calls drop constraint assistant_calls_mode_check;
alter table public.assistant_calls add constraint assistant_calls_mode_check
  check (mode in ('tag', 'research', 'chat', 'title', 'rule')) not valid;
alter table public.assistant_calls validate constraint assistant_calls_mode_check;

-- ---------------------------------------------------------------------------------------------
-- Entity catalog
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0039;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'collections' then jsonb_set(app_private.entity_spec_0039(p_entity), '{write}',
      (app_private.entity_spec_0039(p_entity) -> 'write') || '["rule"]'::jsonb)
    else app_private.entity_spec_0039(p_entity)
  end
$$;

revoke all on function app_private.smart_rule_valid(jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec_0039(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
