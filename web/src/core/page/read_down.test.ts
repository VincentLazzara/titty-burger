// vitest:read_down (WP-10.33, ADR-0018 §3): a parent page's sections, one per direct child.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { linkPlace, treeLibrary } from '../../test/tree';
import { placeId } from './ids';
import { readDownSections } from './read_down';

// apt ─ bath ─ vanity ─ drawer
//     └ bed
const spec = {
  collections: [
    ['apt', null],
    ['bath', 'apt'],
    ['vanity', 'bath'],
    ['drawer', 'vanity'],
    ['bed', 'apt'],
  ] as [string, string | null][],
  items: [
    ['towel', ['bath']],
    ['tap', ['vanity']],
    ['knob', ['drawer']],
    ['lamp', ['bed']],
    ['both', ['bed', 'bath']],
    ['own', ['apt', 'bath']],
    ['soap', ['bath']],
  ] as [string, string[]][],
};

describe('readDownSections', () => {
  const { refs, index, h } = treeLibrary(spec);
  const id = (r: string) => refs.id(r);
  const names = (s: ReturnType<typeof readDownSections>) =>
    s.map((x) => [
      x.childId === id('bath') ? 'bath' : 'bed',
      x.items.map((i) => index.byId.get(i.itemId)!.title),
    ]);

  it('groups by direct child, depth 3 included, newest first without places', () => {
    const s = readDownSections(id('apt'), h, index, { blocks: [], places: [] });
    expect(names(s)).toEqual([
      ['bath', ['soap', 'both', 'towel', 'tap', 'knob']],
      ['bed', ['lamp']],
    ]);
  });

  it('shows an item in two children once, under the first; leaves out direct members', () => {
    const s = readDownSections(id('apt'), h, index, { blocks: [], places: [] });
    const all = s.flatMap((x) => x.items.map((i) => i.itemId));
    expect(all.filter((x) => x === id('both'))).toHaveLength(1);
    expect(all).not.toContain(id('own'));
  });

  it('gives each item its home under the child', () => {
    const s = readDownSections(id('apt'), h, index, { blocks: [], places: [] });
    const home = new Map(s[0].items.map((i) => [i.itemId, i.homeId]));
    expect(home.get(id('towel'))).toBe(id('bath'));
    expect(home.get(id('tap'))).toBe(id('vanity'));
    expect(home.get(id('knob'))).toBe(id('drawer'));
  });

  it("follows the child's page order: its rows, then the rest", () => {
    const row: Row = {
      id: id('row1'),
      collection_id: id('bath'),
      parent_id: null,
      kind: 'row',
      sort_key: 'V',
      block_props: null,
      deleted_at: null,
    };
    const place = (item: string, key: string): Row => ({
      id: placeId(id('bath'), id(item)),
      collection_id: id('bath'),
      item_id: id(item),
      block_id: id('row1'),
      sort_key: key,
    });
    const s = readDownSections(id('apt'), h, index, {
      blocks: [row],
      places: [place('towel', 'A'), place('soap', 'B')],
    });
    expect(names(s)[0]).toEqual(['bath', ['towel', 'soap', 'both', 'tap', 'knob']]);
  });

  it("includes a link on the child's page in the child's order", () => {
    const s = readDownSections(id('apt'), h, index, {
      blocks: [],
      places: [linkPlace(refs, 'bath', 'knob', { sort_key: 'A' })],
    });
    // Keyed places in "Everything else" follow the unkeyed members; vanity's own come after.
    expect(names(s)[0][1]).toEqual(['soap', 'both', 'towel', 'knob', 'tap']);
  });

  it('a child without items has an empty section; a leaf page has none', () => {
    const t = treeLibrary({
      collections: [
        ['a', null],
        ['b', 'a'],
      ],
      items: [],
    });
    expect(readDownSections(t.refs.id('a'), t.h, t.index, { blocks: [], places: [] })).toEqual([
      { childId: t.refs.id('b'), items: [] },
    ]);
    expect(readDownSections(t.refs.id('b'), t.h, t.index, { blocks: [], places: [] })).toEqual([]);
  });

  it('leaves out trashed items', () => {
    const t = treeLibrary({
      collections: [
        ['a', null],
        ['b', 'a'],
      ],
      items: [['gone', ['b'], { deleted_at: '2026-11-01T00:00:00Z' }]],
    });
    expect(
      readDownSections(t.refs.id('a'), t.h, t.index, { blocks: [], places: [] })[0].items,
    ).toEqual([]);
  });
});
