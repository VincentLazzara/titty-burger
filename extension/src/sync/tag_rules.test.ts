// vitest:tag_rules (WP-0.9): tag-rule-cases.json, with the inputs it depends on (tag-norm-cases,
// url-normalization and uuid-namespaces).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  normalizeHost,
  ruleTagRows,
  sha1,
  sourceDomain,
  tagNorm,
  uuidV5,
  type RuleEvent,
  type TagRule,
} from './tags';

function fixture<T>(name: string): T {
  return JSON.parse(
    readFileSync(new URL(`../../../tools/fixtures/${name}`, import.meta.url), 'utf8'),
  ) as T;
}

interface RuleCase {
  name: string;
  event: 'item_created' | 'added_to_collection';
  item: { type: string; source_domain?: string | null };
  collection?: string;
  rules: string[];
  removed?: string[];
  expect: { rule: string; id: string; tag: string; tag_norm: string }[];
}

const rules = fixture<{
  item_id: string;
  collections: Record<string, string>;
  rules: Record<string, Omit<TagRule, 'deleted_at'> & { deleted: boolean }>;
  cases: RuleCase[];
}>('tag-rule-cases.json');

describe('tag rules', () => {
  it.each(rules.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const itemId = rules.item_id;
    const list: TagRule[] = c.rules.map((key) => {
      const { deleted, ...rule } = rules.rules[key];
      return { ...rule, deleted_at: deleted ? '2026-10-01T00:00:00.000Z' : null };
    });
    const event: RuleEvent =
      c.event === 'item_created'
        ? { kind: 'item_created' }
        : { kind: 'added_to_collection', collectionId: rules.collections[c.collection!] };
    // A removed rule tag exists (tombstoned), so its id is among the existing rule rows.
    const removed = new Set(
      (c.removed ?? []).map((key) => uuidV5(NS(), `${itemId}:${rules.rules[key].id}`)),
    );
    const got = ruleTagRows(event, { id: itemId, ...c.item }, list, removed);
    const keyOf = (ruleId: string) =>
      Object.entries(rules.rules).find(([, r]) => r.id === ruleId)![0];
    const rows = got
      .map((r) => ({ rule: keyOf(r.rule_id), id: r.id, tag: r.tag, tag_norm: r.tag_norm }))
      .sort((a, b) => a.rule.localeCompare(b.rule));
    expect(rows).toEqual(c.expect);
    for (const row of got) {
      expect(row).toMatchObject({ item_id: itemId, source: 'rule' });
    }
  });
});

function NS() {
  return fixture<{ namespaces: Record<string, string> }>('uuid-namespaces.json').namespaces
    .NS_RULE_TAG;
}

describe('uuid v5', () => {
  const data = fixture<{
    namespaces: Record<string, string>;
    cases: { namespace: string; name: string; uuid: string }[];
  }>('uuid-namespaces.json');
  it.each(data.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(uuidV5(data.namespaces[c.namespace], c.name)).toBe(c.uuid);
  });
  it('sha1 matches known vectors', () => {
    const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    expect(hex(sha1(new TextEncoder().encode('abc')))).toBe(
      'a9993e364706816aba3e25717850c26c9cd0d89d',
    );
    expect(hex(sha1(new Uint8Array(0)))).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
    expect(hex(sha1(new TextEncoder().encode('a'.repeat(1000))))).toBe(
      '291e9a6c66994949b57ba5e650361e98fc36b1ba',
    );
  });
});

describe('tag normalization', () => {
  const data = fixture<{ cases: { name: string; input: string; tag_norm: string }[] }>(
    'tag-norm-cases.json',
  );
  it.each(data.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(tagNorm(c.input)).toBe(c.tag_norm);
  });
});

describe('url normalization', () => {
  const data = fixture<{
    url_cases: { name: string; url: string; source_domain: string | null }[];
    host_cases: { name: string; host: string; normalized: string | null }[];
  }>('url-normalization.json');
  it.each(data.url_cases.map((c) => [c.name, c] as const))('source_domain: %s', (_name, c) => {
    expect(sourceDomain(c.url)).toBe(c.source_domain);
  });
  it.each(data.host_cases.map((c) => [c.name, c] as const))('host: %s', (_name, c) => {
    expect(normalizeHost(c.host)).toBe(c.normalized);
  });
});
