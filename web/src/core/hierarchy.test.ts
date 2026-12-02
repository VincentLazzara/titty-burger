// vitest:hierarchy (ADR-0018 §1): the read hierarchy over collection rows, any depth.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { readFixture } from '../test/fixtures';
import { buildHierarchy, MAX_COLLECTION_DEPTH } from './hierarchy';

const n = (id: string, parent_id: string | null, sort_key = id, extra: Partial<Row> = {}): Row =>
  ({ id, name: id, parent_id, sort_key, ...extra }) as Row;

// apt ─ bath ─ vanity
//     └ bed
// office
const rows = [
  n('bed', 'apt', 'b'),
  n('bath', 'apt', 'a'),
  n('vanity', 'bath', 'a'),
  n('apt', null, 'a'),
  n('office', null, 'b'),
];
const ids = (rs: Row[]) => rs.map((r) => r.id);

describe('buildHierarchy', () => {
  const h = buildHierarchy(rows);

  it('lists roots and children in sort_key order', () => {
    expect(ids(h.children(null))).toEqual(['apt', 'office']);
    expect(ids(h.children('apt'))).toEqual(['bath', 'bed']);
    expect(h.children('office')).toEqual([]);
    expect(h.children('missing')).toEqual([]);
  });

  it('breaks sort_key ties by id, bytewise', () => {
    const t = buildHierarchy([n('b', null, 'k'), n('a', null, 'k'), n('Z', null, 'k')]);
    expect(ids(t.children(null))).toEqual(['Z', 'a', 'b']);
  });

  it('gives the parent, ancestors, path and depth', () => {
    expect(h.parentOf('vanity')).toBe('bath');
    expect(h.parentOf('apt')).toBeNull();
    expect(h.ancestors('vanity')).toEqual(['bath', 'apt']);
    expect(ids(h.path('vanity'))).toEqual(['apt', 'bath', 'vanity']);
    expect(h.path('missing')).toEqual([]);
    expect(h.depth('apt')).toBe(0);
    expect(h.depth('vanity')).toBe(2);
    expect(h.depth('missing')).toBe(-1);
  });

  it('lists descendants depth first in sibling order', () => {
    expect(h.descendants('apt')).toEqual(['bath', 'vanity', 'bed']);
    expect(h.subtree('bath')).toEqual(new Set(['bath', 'vanity']));
    expect(h.descendants('office')).toEqual([]);
  });

  it('orders the tree depth first with depths, and hides collapsed subtrees', () => {
    expect(h.ordered().map((e) => [e.row.id, e.depth, e.hasChildren])).toEqual([
      ['apt', 0, true],
      ['bath', 1, true],
      ['vanity', 2, false],
      ['bed', 1, false],
      ['office', 0, false],
    ]);
    expect(h.visible(new Set(['bath'])).map((e) => e.row.id)).toEqual([
      'apt',
      'bath',
      'bed',
      'office',
    ]);
  });

  it('answers strict ancestry', () => {
    expect(h.isAncestor('apt', 'vanity')).toBe(true);
    expect(h.isAncestor('apt', 'apt')).toBe(false);
    expect(h.isAncestor('vanity', 'apt')).toBe(false);
    expect(h.isAncestor('apt', 'office')).toBe(false);
  });

  it('refuses a nest into itself, a descendant or a missing collection', () => {
    expect(h.canNest('bath', 'bath')).toBe(false);
    expect(h.canNest('apt', 'vanity')).toBe(false);
    expect(h.canNest('apt', 'bath')).toBe(false);
    expect(h.canNest('bath', 'nope')).toBe(false);
    expect(h.canNest('nope', 'apt')).toBe(false);
    expect(h.canNest('office', 'vanity')).toBe(true);
    expect(h.canNest('vanity', null)).toBe(true);
    expect(h.canNest('bed', 'apt')).toBe(true);
  });

  it('has no depth limit', () => {
    const deep = Array.from({ length: 50 }, (_, i) => n(`c${i}`, i ? `c${i - 1}` : null));
    const d = buildHierarchy(deep);
    expect(d.depth('c49')).toBe(49);
    expect(d.path('c49')).toHaveLength(50);
    expect(d.descendants('c0')).toHaveLength(49);
    expect(d.canNest('c0', 'c49')).toBe(false);
  });

  it('treats a child of a deleted or missing parent as a root, and leaves out unnamed rows', () => {
    const t = buildHierarchy([
      n('gone', null, 'a', { deleted_at: '2026-01-01' }),
      n('orphan', 'gone', 'b'),
      n('lost', 'never', 'c'),
      n('tomb', null, 'd', { name: null }),
    ]);
    expect(ids(t.children(null))).toEqual(['orphan', 'lost']);
    expect(t.has('gone')).toBe(false);
    expect(t.has('tomb')).toBe(false);
    expect(t.parentOf('orphan')).toBeNull();
    expect(t.depth('lost')).toBe(0);
  });

  it('makes every collection on a cycle a root, with a visited set', () => {
    // Two devices each nested one under the other while offline.
    const t = buildHierarchy([n('x', 'y'), n('y', 'x'), n('z', 'y')]);
    expect(ids(t.children(null))).toEqual(['x', 'y']);
    expect(t.parentOf('x')).toBeNull();
    expect(t.parentOf('y')).toBeNull();
    expect(ids(t.path('z'))).toEqual(['y', 'z']);
    expect(t.ordered().map((e) => e.row.id)).toEqual(['x', 'y', 'z']);
    const s = buildHierarchy([n('self', 'self')]);
    expect(ids(s.children(null))).toEqual(['self']);
    expect(s.descendants('self')).toEqual([]);
  });

  it('finds an item’s home in a subtree: nearest first, tree order on ties', () => {
    const m = new Map<string, string[]>([
      ['sink', ['vanity']],
      ['lamp', ['bed', 'vanity']],
      ['two', ['bed', 'bath']],
      ['own', ['apt', 'bath']],
      ['away', ['office']],
    ]);
    const t = buildHierarchy(rows, m);
    expect(t.homeIn('sink', 'apt')).toBe('vanity');
    expect(t.homeIn('lamp', 'apt')).toBe('bed');
    expect(t.homeIn('two', 'apt')).toBe('bath');
    expect(t.homeIn('own', 'apt')).toBe('apt');
    expect(t.homeIn('away', 'apt')).toBeNull();
    expect(t.homeIn('sink', 'bath')).toBe('vanity');
    expect(t.homeIn('nobody', 'apt')).toBeNull();
  });
});

interface TreeCase {
  name: string;
  collections: { ref: string; parent: string | null; sort_key: string; deleted?: boolean }[];
  ordered: [string, number][];
  descendants: Record<string, string[]>;
  can_nest: { ref: string; parent: string | null; ok: boolean }[];
}

describe('collection-tree-cases.json', () => {
  const fixture = readFixture<{ cases: TreeCase[] }>('collection-tree-cases.json');
  for (const c of fixture.cases) {
    it(c.name, () => {
      const t = buildHierarchy(
        c.collections.map((r) =>
          n(r.ref, r.parent, r.sort_key, r.deleted ? { deleted_at: '2026-11-01T00:00:00Z' } : {}),
        ),
      );
      expect(t.ordered().map((e) => [e.row.id, e.depth])).toEqual(c.ordered);
      for (const [ref, want] of Object.entries(c.descendants))
        expect(t.descendants(ref)).toEqual(want);
      for (const q of c.can_nest)
        expect([q.ref, q.parent, t.canNest(q.ref, q.parent)]).toEqual([q.ref, q.parent, q.ok]);
    });
  }
});

describe('a long chain', () => {
  it('walks 1 000 levels without overflowing', () => {
    const chain = Array.from({ length: 1000 }, (_, i) =>
      n(`c${String(i).padStart(4, '0')}`, i ? `c${String(i - 1).padStart(4, '0')}` : null),
    );
    const t = buildHierarchy(chain);
    expect(t.depth('c0999')).toBe(999);
    expect(t.descendants('c0000')).toHaveLength(999);
    expect(t.ordered()).toHaveLength(1000);
    expect(t.canNest('c0000', 'c0999')).toBe(false);
  });
});

describe('the server’s depth bound', () => {
  // c00 (depth 0) .. c32 (depth 32): the deepest level the server takes.
  const id = (i: number) => `c${String(i).padStart(2, '0')}`;
  const chain = Array.from({ length: MAX_COLLECTION_DEPTH + 1 }, (_, i) =>
    n(id(i), i ? id(i - 1) : null),
  );
  const t = buildHierarchy([...chain, n('leaf', null, 'x'), n('root', null, 'y')]);

  it('is 32 levels below a root, as 0031', () => expect(MAX_COLLECTION_DEPTH).toBe(32));

  it('measures the height of a subtree', () => {
    expect(t.height(id(0))).toBe(32);
    expect(t.height('leaf')).toBe(0);
    expect(t.height('missing')).toBe(-1);
  });

  it('refuses a nest that would end deeper than 32, and says why', () => {
    expect(t.canNest('leaf', id(31))).toBe(true);
    expect(t.nestError('leaf', id(31))).toBeNull();
    expect(t.canNest('leaf', id(32))).toBe(false);
    expect(t.nestError('leaf', id(32))).toBe('too_deep');
    // The moved collection's own levels count.
    expect(t.nestError(id(0), 'root')).toBe('too_deep');
    expect(t.nestError(id(1), 'root')).toBeNull();
    expect(t.nestError(id(0), id(5))).toBe('cycle');
    expect(t.nestError(id(3), id(3))).toBe('cycle');
    expect(t.nestError('leaf', 'nope')).toBe('missing');
  });

  it('says whether a new collection fits under a parent', () => {
    expect(t.canHoldChild(id(31))).toBe(true);
    expect(t.canHoldChild(id(32))).toBe(false);
    expect(t.canHoldChild(null)).toBe(true);
  });
});
