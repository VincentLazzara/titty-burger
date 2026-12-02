// vitest:page_model (WP-10.14, ADR-0013 §3): blocks and places to a collection page. The tree
// from blocks, the order inside a container (keyed, unkeyed newest first, ties), places of gone
// rows and of items that left, smart rows, tabs, and nodes under boards.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { uuidV5 } from '@saver/extension/sync/tags';
import { NS_COLLECTION_PAGE, NS_COLLECTION_PLACE, pageBlockId, placeId } from './ids';
import { blockTree, buildPage, type Page } from './model';

const C = '0192f0c3-0000-7000-8000-0000000000c1';
const OTHER = '0192f0c3-0000-7000-8000-0000000000c2';
const DELETED = '2026-11-07T10:00:00.000Z';
const id = (n: number) => `0192f0c3-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
// Items i1..i9; members are passed newest first.
const I = Array.from({ length: 10 }, (_, n) => id(0x100 + n));

interface BlockOpts {
  parent?: string | null;
  key?: string | null;
  props?: Record<string, unknown> | null;
  deleted?: boolean;
  collection?: string;
}

function block(bid: string, kind: string, o: BlockOpts = {}): Row {
  return {
    id: bid,
    collection_id: o.collection ?? C,
    parent_id: o.parent ?? null,
    kind,
    sort_key: o.key === undefined ? 'V' : o.key,
    block_props: o.props ?? null,
    deleted_at: o.deleted ? DELETED : null,
  };
}

function place(
  itemId: string,
  blockId: string | null,
  key: string | null,
  o: { deleted?: boolean; collection?: string } = {},
): Row {
  const c = o.collection ?? C;
  return {
    id: placeId(c, itemId),
    collection_id: c,
    item_id: itemId,
    block_id: blockId,
    sort_key: key,
    deleted_at: o.deleted ? DELETED : null,
  };
}

const item = (itemId: string, extra: Record<string, unknown> = {}): Row => ({
  id: itemId,
  type: 'image',
  deleted_at: null,
  ...extra,
});

const ids = (rows: { id: string }[] | undefined) => (rows ?? []).map((r) => r.id);
const page = (input: Partial<Parameters<typeof buildPage>[0]>): Page =>
  buildPage({ collectionId: C, blocks: [], places: [], members: [], ...input });

describe('ids', () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL('../../../../tools/fixtures/uuid-namespaces.json', import.meta.url),
      'utf8',
    ),
  ) as {
    namespaces: Record<string, string>;
    cases: { namespace: string; name: string; uuid: string }[];
  };

  it('are the shared namespaces, and give the fixture cases', () => {
    expect(fixture.namespaces.NS_COLLECTION_PAGE).toBe(NS_COLLECTION_PAGE);
    expect(fixture.namespaces.NS_COLLECTION_PLACE).toBe(NS_COLLECTION_PLACE);
    const pages = fixture.cases.filter((c) => c.namespace === 'NS_COLLECTION_PAGE');
    const places = fixture.cases.filter((c) => c.namespace === 'NS_COLLECTION_PLACE');
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(places.length).toBeGreaterThanOrEqual(2);
    for (const c of pages) expect(pageBlockId(c.name)).toBe(c.uuid);
    for (const c of places) {
      const [collection, itemId] = c.name.split(':');
      expect(placeId(collection, itemId)).toBe(c.uuid);
    }
  });

  it('are uuidv5 of the collection, and of collection and item, in lower case', () => {
    expect(pageBlockId(C)).toBe(uuidV5(NS_COLLECTION_PAGE, C));
    expect(pageBlockId(C.toUpperCase())).toBe(pageBlockId(C));
    expect(placeId(C, I[1])).toBe(uuidV5(NS_COLLECTION_PLACE, `${C}:${I[1]}`));
    expect(placeId(C.toUpperCase(), I[1].toUpperCase())).toBe(placeId(C, I[1]));
    expect(placeId(C, I[1])).not.toBe(placeId(OTHER, I[1]));
    expect(pageBlockId(C)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe('the tree from blocks', () => {
  const P = pageBlockId(C);
  const [r1, t1, d1, t2, orphan, under, alien, widget] = [1, 2, 3, 4, 5, 6, 7, 8].map(id);

  it('lists top-level blocks by key then id, without deleted, foreign or unknown blocks', () => {
    const p = page({
      blocks: [
        block(P, 'page', { key: 'V', props: { doc_color: '#112233' } }),
        block(d1, 'divider', { key: 'B' }),
        block(t1, 'text', { key: 'B' }),
        block(r1, 'row', { key: 'A' }),
        block(t2, 'text', { key: '0V', deleted: true }),
        block(orphan, 'text', { key: 'C', parent: id(999) }),
        block(under, 'text', { key: 'D', parent: P }),
        block(alien, 'text', { key: '0', collection: OTHER }),
        block(widget, 'widget', { key: '1' }),
      ],
    });
    expect(p.page?.id).toBe(P);
    expect(p.style.docColor).toBe('#112233');
    // t1 and d1 tie on 'B': the lower id first.
    expect(ids(p.blocks)).toEqual([r1, t1, d1, orphan, under]);
    expect(p.blocks.every((b) => b.parent === null)).toBe(true);
    expect(p.byId.has(t2)).toBe(false);
    expect(p.byId.has(alien)).toBe(false);
    expect(p.byId.has(widget)).toBe(false);
    expect(p.byId.get(orphan)?.row.parent_id).toBe(id(999));
  });

  it('sorts a block without a key first', () => {
    const p = page({ blocks: [block(t1, 'text', { key: 'A' }), block(t2, 'text', { key: null })] });
    expect(ids(p.blocks)).toEqual([t2, t1]);
  });

  it('keeps a page without a page block, with the default style', () => {
    const p = page({ blocks: [block(t1, 'text')] });
    expect(p.page).toBeNull();
    expect(p.style.preset).toBe('original');
    expect(p.style.restLayout).toBe('masonry');
  });

  it('takes only the page block with the collection’s page id', () => {
    const p = page({ blocks: [block(id(77), 'page', { props: { doc_color: '#000000' } })] });
    expect(p.page).toBeNull();
    expect(p.blocks).toEqual([]);
  });

  it('reads props as an object and ignores anything else', () => {
    const p = page({
      blocks: [
        block(t1, 'text', { key: 'A', props: { style: 'heading' } }),
        { ...block(t2, 'text', { key: 'B' }), block_props: '[1]' },
      ],
    });
    expect(p.byId.get(t1)?.props).toEqual({ style: 'heading' });
    expect(p.byId.get(t2)?.props).toEqual({});
  });
});

describe('tabs', () => {
  const [tA, tB, tC, r1, x1, x2, x3] = [1, 2, 3, 4, 5, 6, 7].map(id);

  it('lists tabs in order with their own blocks; the body keeps the rest', () => {
    const p = page({
      blocks: [
        block(tA, 'tab', { key: 'B', props: { name: 'Ideas' } }),
        block(tB, 'tab', { key: 'A', props: { name: 'Moodboard' } }),
        block(x1, 'text', { key: 'A' }),
        block(r1, 'row', { key: 'B', parent: tA }),
        block(x2, 'text', { key: 'A', parent: tA }),
        // A tab inside a tab shows as a tab of the page.
        block(tC, 'tab', { key: 'C', parent: tA }),
        // A block whose tab is gone shows at the top level.
        block(x3, 'text', { key: 'C', parent: id(404) }),
      ],
    });
    expect(ids(p.tabs)).toEqual([tB, tA, tC]);
    expect(ids(p.byId.get(tA)?.children)).toEqual([x2, r1]);
    expect(ids(p.blocks)).toEqual([x1, x3]);
    expect(p.activeTab).toBeNull();
    expect(p.rows.has(r1)).toBe(true);
  });

  it('opens on the first tab when the page body is empty', () => {
    const p = page({
      blocks: [block(tA, 'tab', { key: 'B' }), block(tB, 'tab', { key: 'A' })],
    });
    expect(p.activeTab).toBe(tB);
  });

  it('shows a block of a deleted tab at the top level, unless it was deleted with it', () => {
    const p = page({
      blocks: [block(tA, 'tab', { deleted: true }), block(x1, 'text', { parent: tA })],
    });
    expect(p.tabs).toEqual([]);
    expect(ids(p.blocks)).toEqual([x1]);
  });
});

describe('boards', () => {
  const [b1, b2, n1, n2, n3, n4, x1] = [1, 2, 3, 4, 5, 6, 7].map(id);

  it('holds nodes under their board, in key order', () => {
    const p = page({
      blocks: [
        block(b1, 'board', { key: 'A' }),
        block(b2, 'board', { key: 'B', deleted: true }),
        block(n1, 'node', { parent: b1, key: 'B' }),
        block(n2, 'node', { parent: b1, key: 'A' }),
        block(n3, 'node', { parent: b2 }),
        block(n4, 'node', { parent: id(500) }),
        block(x1, 'text', { parent: b1, key: 'C' }),
      ],
    });
    expect(ids(p.boards.get(b1))).toEqual([n2, n1]);
    expect(ids(p.byId.get(b1)?.children)).toEqual([n2, n1]);
    expect(p.boards.has(b2)).toBe(false);
    // Nodes of a gone board, and nodes at the top level, are not shown anywhere.
    expect(p.byId.has(n3)).toBe(false);
    expect(p.byId.has(n4)).toBe(false);
    // A block that is not a node shows at the top level, not on the board.
    expect(ids(p.blocks)).toEqual([b1, x1]);
  });

  it('keeps a board inside a tab', () => {
    const p = page({
      blocks: [
        block(id(9), 'tab'),
        block(b1, 'board', { parent: id(9) }),
        block(n1, 'node', { parent: b1 }),
      ],
    });
    expect(ids(p.byId.get(id(9))?.children)).toEqual([b1]);
    expect(ids(p.boards.get(b1))).toEqual([n1]);
  });
});

describe('order inside a container', () => {
  const r1 = id(1);

  it('puts unkeyed items first, newest first, then keyed ones by key and item id', () => {
    const members = I.slice(1, 7).map((x) => item(x));
    const p = page({
      blocks: [block(r1, 'row')],
      members,
      places: [
        place(I[4], r1, 'B'),
        place(I[5], r1, 'A'),
        place(I[2], r1, 'A'),
        place(I[3], r1, null),
        place(I[6], r1, ''),
      ],
    });
    expect(ids(p.rows.get(r1))).toEqual([I[3], I[6], I[2], I[5], I[4]]);
    expect(ids(p.rest)).toEqual([I[1]]);
    expect(p.rowOf.get(I[2])).toBe(r1);
    expect(p.rowOf.get(I[1])).toBeNull();
    // The editor keys moves from these: the key that counts in the container, and the place.
    expect(p.keyOf.get(I[2])).toBe('A');
    expect(p.keyOf.get(I[6])).toBeNull();
    expect(p.keyOf.get(I[1])).toBeNull();
    expect(p.places.get(I[4])?.id).toBe(placeId(C, I[4]));
    expect(p.places.has(I[1])).toBe(false);
  });

  it('orders "Everything else" the same way', () => {
    const members = I.slice(1, 6).map((x) => item(x));
    const p = page({
      members,
      places: [place(I[2], null, 'B'), place(I[4], null, 'A')],
    });
    expect(ids(p.rest)).toEqual([I[1], I[3], I[5], I[4], I[2]]);
  });

  it('compares keys bytewise', () => {
    const p = page({
      blocks: [block(r1, 'row')],
      members: [item(I[1]), item(I[2])],
      places: [place(I[1], r1, 'a'), place(I[2], r1, 'Z')],
    });
    expect(ids(p.rows.get(r1))).toEqual([I[2], I[1]]);
  });

  it('returns items as the member rows the caller passed', () => {
    const rows = [item(I[1], { title: 'kept' })];
    const p = page({ members: rows });
    expect(p.rest[0]).toBe(rows[0]);
  });
});

describe('places that no longer count', () => {
  const [r1, r2, t1] = [1, 2, 3].map(id);

  it('send items of gone rows to "Everything else" and ignore items that left', () => {
    const members = I.slice(1, 6).map((x) => item(x));
    const p = page({
      blocks: [block(r1, 'row', { deleted: true }), block(r2, 'row'), block(t1, 'text')],
      members,
      places: [
        place(I[1], r1, 'A'),
        place(I[2], t1, 'A'),
        place(I[3], id(404), 'A'),
        place(I[9], r2, 'A'),
        place(I[4], r2, 'A', { deleted: true }),
        place(I[5], r2, 'A', { collection: OTHER }),
      ],
    });
    expect(p.rows.has(r1)).toBe(false);
    expect(ids(p.rows.get(r2))).toEqual([]);
    // All unkeyed now: newest first, as the members came.
    expect(ids(p.rest)).toEqual([I[1], I[2], I[3], I[4], I[5]]);
  });

  it('ignores a row of another collection', () => {
    const p = page({
      blocks: [block(r1, 'row', { collection: OTHER })],
      members: [item(I[1])],
      places: [place(I[1], r1, 'A')],
    });
    expect(ids(p.rest)).toEqual([I[1]]);
  });

  it('prefers the place with the canonical id when an item has two', () => {
    const p = page({
      blocks: [block(r1, 'row'), block(r2, 'row')],
      members: [item(I[1])],
      places: [{ ...place(I[1], r2, 'A'), id: id(0xfff) }, place(I[1], r1, 'A')],
    });
    expect(ids(p.rows.get(r1))).toEqual([I[1]]);
    expect(ids(p.rows.get(r2))).toEqual([]);
  });
});

describe('smart rows', () => {
  const [s1, r2, s3, plain] = [1, 2, 3, 4].map(id);
  const matchRule = (it: Row, chips: readonly string[]) => chips.every((c) => it.color === c);
  const members = [
    item(I[1], { color: 'red' }),
    item(I[2], { color: 'red' }),
    item(I[3], { color: 'red' }),
    item(I[4], { color: 'blue' }),
    item(I[5], { color: 'red' }),
    item(I[6], { color: 'red' }),
  ];
  const blocks = [
    block(s1, 'row', { key: 'A', props: { rule: ['red'] } }),
    block(r2, 'row', { key: 'B' }),
    block(s3, 'row', { key: 'C', props: { rule: ['red'] } }),
    block(plain, 'row', { key: 'D', props: { rule: [] } }),
  ];
  const places = [
    place(I[2], r2, 'A'),
    place(I[3], s1, 'A'),
    place(I[4], s1, 'B'),
    // Moved to "Everything else" by hand: it stays there.
    place(I[5], null, 'A'),
    // Back where it started (an undone first move): it counts as not placed.
    place(I[6], null, null),
  ];

  it('fill with matching items not placed elsewhere; manual places still order them', () => {
    const p = page({ blocks, places, members, matchRule });
    expect(ids(p.rows.get(s1))).toEqual([I[1], I[6], I[3], I[4]]);
    expect(ids(p.rows.get(r2))).toEqual([I[2]]);
    // An item is in at most one row: the first smart row in page order takes it.
    expect(ids(p.rows.get(s3))).toEqual([]);
    expect(ids(p.rows.get(plain))).toEqual([]);
    expect(ids(p.rest)).toEqual([I[5]]);
    expect(p.smart.has(s1)).toBe(true);
    expect(p.smart.has(plain)).toBe(false);
  });

  it('hold only their manual places without a matcher', () => {
    const p = page({ blocks, places, members });
    expect(ids(p.rows.get(s1))).toEqual([I[3], I[4]]);
    expect(ids(p.rest)).toEqual([I[1], I[6], I[5]]);
  });

  it('read the rule in page order through tabs', () => {
    const tab = id(9);
    const inTab = id(10);
    const p = page({
      blocks: [
        block(tab, 'tab', { key: 'A' }),
        block(inTab, 'row', { key: 'A', parent: tab, props: { rule: ['red'] } }),
        block(s1, 'row', { key: 'Z', props: { rule: ['red'] } }),
      ],
      members: [item(I[1], { color: 'red' })],
      matchRule,
    });
    // The body comes before the tabs.
    expect(ids(p.rows.get(s1))).toEqual([I[1]]);
    expect(ids(p.rows.get(inTab))).toEqual([]);
  });

  it('ignore a rule that is not a list of chips', () => {
    const p = page({
      blocks: [block(s1, 'row', { props: { rule: 'red' } })],
      members: [item(I[1], { color: 'red' })],
      matchRule,
    });
    expect(ids(p.rows.get(s1))).toEqual([]);
  });
});

describe('numbered lists', () => {
  it('count consecutive numbered text blocks in each container', () => {
    const [a, b, c, d, e] = [1, 2, 3, 4, 5].map(id);
    const p = page({
      blocks: [
        block(a, 'text', { key: 'A', props: { style: 'number' } }),
        block(b, 'text', { key: 'B', props: { style: 'number' } }),
        block(c, 'text', { key: 'C', props: { style: 'body' } }),
        block(d, 'text', { key: 'D', props: { style: 'number' } }),
        block(e, 'divider', { key: 'E' }),
      ],
    });
    expect([a, b, d].map((x) => p.numbers.get(x))).toEqual([1, 2, 1]);
    expect(p.numbers.has(c)).toBe(false);
  });
});

describe('blockTree', () => {
  it('is the block part of buildPage, for the editor', () => {
    const tree = blockTree(C, [
      block(id(1), 'text', { key: 'B' }),
      block(id(2), 'row', { key: 'A' }),
    ]);
    expect(ids(tree.blocks)).toEqual([id(2), id(1)]);
    expect(tree.page).toBeNull();
  });
});
