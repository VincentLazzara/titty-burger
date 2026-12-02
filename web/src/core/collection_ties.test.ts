// vitest:collection_ties (found by the AU-2 sweep): siblings with equal sort_keys have no key
// between them; between(k, k) gave a key after both, so a collection dropped among them landed
// past them. Siblings order by (sort_key, id) (ADR-0018 §1; never seq, which every write bumps).
// A move gives the later members of each tie new keys between their neighbours, in that order,
// and writes only those; the first of a tie keeps its key. The move's Undo puts every key back.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { offlineAccount, seed } from '../test/account';
import { moveCollectionTo } from '../ui/library/collection_moves';
import { buildHierarchy } from './hierarchy';
import { Organizer } from './organize';
import { LibraryIndex } from './scope';

const T0 = Date.parse('2026-11-29T10:00:00Z');
// Ids that sort as their letters: A, B and C tie on 'V' and order by id.
const ID = (c: string) => `01a22600-0000-7000-8000-00000000000${c}`;

async function setup(keys: Record<string, string>) {
  const off = await offlineAccount('01920000-0000-7000-8000-00000000beef', T0);
  await seed(
    off.account,
    Object.entries(keys).map(([name, sort_key]) => ({
      entity: 'collections',
      row: { id: ID(name.toLowerCase()), name, parent_id: null, sort_key, deleted_at: null },
    })),
  );
  return { ...off, organize: new Organizer(off.account) };
}
type Acc = Awaited<ReturnType<typeof setup>>;

const names = async (acc: Acc) =>
  buildHierarchy(await acc.account.store.rows('collections'))
    .children(null)
    .map((c) => c.name);
const keys = async (acc: Acc) =>
  Object.fromEntries(
    (await acc.account.store.rows('collections')).map((c) => [c.name, c.sort_key]),
  );

describe('moving a collection among siblings whose keys tie', () => {
  it('lands where it was dropped, and placeCollection with what it re-keyed undoes it exactly', async () => {
    const acc = await setup({ A: 'V', B: 'V', C: 'V', D: 'k' });
    const before = await keys(acc);
    expect(await names(acc)).toEqual(['A', 'B', 'C', 'D']);
    const rekeyed = await acc.organize.moveCollection(ID('d'), 1);
    expect(await names(acc)).toEqual(['A', 'D', 'B', 'C']);
    // Only the later members of the tie were re-keyed; A, the first, kept 'V'.
    expect(Object.keys(rekeyed).sort()).toEqual([ID('b'), ID('c')]);
    expect((await keys(acc)).A).toBe('V');
    await acc.organize.placeCollection(ID('d'), null, 'k', rekeyed);
    expect(await keys(acc)).toEqual(before);
    expect(await names(acc)).toEqual(['A', 'B', 'C', 'D']);
    acc.account.close();
  });

  it('moves between two tied siblings too (Move up), not past them', async () => {
    const acc = await setup({ A: 'V', B: 'V', C: 'V' });
    await acc.organize.moveCollection(ID('c'), 1);
    expect(await names(acc)).toEqual(['A', 'C', 'B']);
    acc.account.close();
  });

  it('fixes a tie elsewhere among the siblings by re-keying only its later member', async () => {
    const acc = await setup({ A: 'F', B: 'V', C: 'V', D: 'k' });
    const rekeyed = await acc.organize.moveCollection(ID('a'), 3);
    expect(await names(acc)).toEqual(['B', 'C', 'D', 'A']);
    expect(Object.keys(rekeyed)).toEqual([ID('c')]);
    expect((await keys(acc)).B).toBe('V');
    acc.account.close();
  });

  it('writes only the moved key when nothing ties', async () => {
    const acc = await setup({ A: 'F', B: 'V', C: 'k' });
    expect(await acc.organize.moveCollection(ID('c'), 0)).toEqual({});
    expect(await names(acc)).toEqual(['C', 'A', 'B']);
    expect(await acc.account.store.db.outbox.count()).toBe(1);
    acc.account.close();
  });

  it('the sidebar move’s Undo (toast or ⌘Z) restores the tied keys and the order', async () => {
    const acc = await setup({ A: 'V', B: 'V', C: 'V', D: 'k' });
    const before = await keys(acc);
    const undos: (() => void)[] = [];
    const app = {
      organize: acc.organize,
      library: {
        index: new LibraryIndex({
          items: [],
          collections: (await acc.account.store.rows('collections')) as Row[],
          item_collections: [],
          item_tags: [],
          reading_content: [],
        }),
      },
      notify: (_m: string, opts?: unknown) => {
        const run = (opts as { action?: { run(): void } } | undefined)?.action?.run;
        if (run) undos.push(run);
      },
    };
    expect(await moveCollectionTo(app, ID('d'), null, 1)).toBe(true);
    expect(await names(acc)).toEqual(['A', 'D', 'B', 'C']);
    undos.at(-1)!();
    await new Promise((r) => setTimeout(r, 30));
    expect(await keys(acc)).toEqual(before);
    expect(await names(acc)).toEqual(['A', 'B', 'C', 'D']);
    acc.account.close();
  });
});
