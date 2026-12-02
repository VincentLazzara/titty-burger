// vitest:uuid_namespaces (WP-10.14): tools/fixtures/uuid-namespaces.json is complete and every
// layer can compute its ids from it. Each namespace documents its name format and has cases; the
// collection page namespaces (ADR-0013 §3) give one page block per collection and one place per
// collection and item. tag_rules.test.ts checks every case against uuidV5 too.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { uuidV5 } from './tags';

interface Fixture {
  namespaces: Record<string, string>;
  names: Record<string, { format: string; used_for: string }>;
  cases: { namespace: string; name: string; uuid: string }[];
}

const data = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/uuid-namespaces.json', import.meta.url), 'utf8'),
) as Fixture;

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const V5 = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

describe('uuid namespaces', () => {
  it('documents and tests every namespace, each one distinct', () => {
    const names = Object.keys(data.namespaces).sort();
    expect(Object.keys(data.names).sort()).toEqual(names);
    for (const ns of names) {
      expect(data.cases.filter((c) => c.namespace === ns).length, ns).toBeGreaterThanOrEqual(2);
    }
    expect(new Set(Object.values(data.namespaces)).size).toBe(names.length);
  });

  it('has fresh random namespaces for collection pages', () => {
    expect(data.namespaces.NS_COLLECTION_PAGE).toMatch(V4);
    expect(data.namespaces.NS_COLLECTION_PLACE).toMatch(V4);
    expect(data.names.NS_COLLECTION_PAGE.format).toBe('<collection_id>');
    expect(data.names.NS_COLLECTION_PLACE.format).toBe('<collection_id>:<item_id>');
  });

  it.each(
    data.cases
      .filter((c) => c.namespace.startsWith('NS_COLLECTION_'))
      .map((c) => [`${c.namespace} ${c.name}`, c] as const),
  )('%s', (_label, c) => {
    const format = c.namespace === 'NS_COLLECTION_PAGE' ? `^${UUID}$` : `^${UUID}:${UUID}$`;
    expect(c.name).toMatch(new RegExp(format));
    expect(c.uuid).toMatch(V5);
    expect(uuidV5(data.namespaces[c.namespace], c.name)).toBe(c.uuid);
  });

  it('gives two browsers the same ids and different collections different ids', () => {
    const ns = data.namespaces;
    const home = '0192f0c3-7d2e-7a10-9c4e-3f1d2b5a6c7d';
    const attic = '01920000-0000-7000-8000-0000000000c1';
    const lamp = '01920000-0000-7000-8000-0000000000a1';
    expect(uuidV5(ns.NS_COLLECTION_PAGE, home)).toBe(uuidV5(ns.NS_COLLECTION_PAGE, home));
    expect(uuidV5(ns.NS_COLLECTION_PAGE, home)).not.toBe(uuidV5(ns.NS_COLLECTION_PAGE, attic));
    expect(uuidV5(ns.NS_COLLECTION_PLACE, `${home}:${lamp}`)).not.toBe(
      uuidV5(ns.NS_COLLECTION_PLACE, `${attic}:${lamp}`),
    );
    // The page block and a place never share an id, even for the same collection id text.
    expect(uuidV5(ns.NS_COLLECTION_PAGE, home)).not.toBe(uuidV5(ns.NS_COLLECTION_PLACE, home));
  });
});
