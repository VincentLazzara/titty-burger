// vitest:page_rows (WP-10.14): a collection page reads its rows from the account database in a
// query of its own (phase-7 review cr #6: one collection's, not the whole library's). Blocks come
// with their tombstones (core/page/model drops them).
import { describe, expect, it } from 'vitest';
import { uuid7 } from '@saver/extension/sync/hlc';
import { offlineAccount, seed } from '../test/account';
import { readCollectionPageRows } from './library';

const row = (id: string, fields: Record<string, unknown>) => ({
  id,
  created_at: '2026-11-07T10:00:00Z',
  updated_at: '2026-11-07T10:00:00Z',
  deleted_at: null,
  field_versions: {},
  ...fields,
});

describe('library pages', () => {
  it('starts empty', async () => {
    const { account } = await offlineAccount(uuid7());
    expect(await readCollectionPageRows(account, uuid7())).toEqual({
      blocks: [],
      places: [],
      below: { blocks: [], places: [] },
    });
  });

  it('reads one collection’s blocks and places, tombstones included', async () => {
    const { account } = await offlineAccount(uuid7());
    const [home, attic, lamp, chair] = [uuid7(), uuid7(), uuid7(), uuid7()];
    const [page, rowA, rowB, gone] = [uuid7(), uuid7(), uuid7(), uuid7()];
    await seed(account, [
      { entity: 'items', row: row(lamp, { type: 'image', title: 'Lamp' }) },
      { entity: 'items', row: row(chair, { type: 'image', title: 'Chair' }) },
      { entity: 'collections', row: row(home, { name: 'Home' }) },
      { entity: 'collections', row: row(attic, { name: 'Attic' }) },
      { entity: 'page_blocks', row: row(page, { collection_id: home, kind: 'page' }) },
      {
        entity: 'page_blocks',
        row: row(rowA, { collection_id: home, kind: 'row', sort_key: 'V' }),
      },
      { entity: 'page_blocks', row: row(rowB, { collection_id: attic, kind: 'row' }) },
      {
        entity: 'page_blocks',
        row: {
          ...row(gone, { collection_id: home, kind: 'row' }),
          deleted_at: '2026-11-07T11:00:00Z',
        },
      },
      {
        entity: 'collection_places',
        row: row(uuid7(), { collection_id: home, item_id: lamp, block_id: rowA, sort_key: 'V' }),
      },
      {
        entity: 'collection_places',
        row: row(uuid7(), { collection_id: home, item_id: chair, block_id: gone, sort_key: 'k' }),
      },
      {
        entity: 'collection_places',
        row: row(uuid7(), { collection_id: attic, item_id: lamp, block_id: null }),
      },
    ]);

    const mine = await readCollectionPageRows(account, home);
    expect(mine.blocks.map((b) => b.id).sort()).toEqual([page, rowA, gone].sort());
    expect(mine.blocks.find((b) => b.id === gone)?.deleted_at).not.toBeNull();
    expect(mine.places.map((p) => p.item_id).sort()).toEqual([lamp, chair].sort());
    const theirs = await readCollectionPageRows(account, attic);
    expect(theirs.blocks.map((b) => b.id)).toEqual([rowB]);
    expect(theirs.places.map((p) => p.item_id)).toEqual([lamp]);
  });

  it('reads one page among many in one read', async () => {
    const { account } = await offlineAccount(uuid7());
    const collections = Array.from({ length: 20 }, () => uuid7());
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      entity: i % 2 ? 'page_blocks' : 'collection_places',
      row: row(uuid7(), {
        collection_id: collections[Math.floor(i / 2) % collections.length],
        kind: 'node',
        item_id: uuid7(),
      }),
    }));
    await seed(account, rows);
    for (const c of collections.slice(0, 3)) {
      const rows = await readCollectionPageRows(account, c);
      expect(rows.blocks).toHaveLength(25);
      expect(rows.places).toHaveLength(25);
      expect([...rows.blocks, ...rows.places].every((r) => r.collection_id === c)).toBe(true);
    }
  }, 30_000);
});
