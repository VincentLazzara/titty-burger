// A signed-in library over an offline account, for UI tests of the library's actions and their
// undo (round 2 review, 2026-12-01): the real Organizer and Stacker write the rows, and the views'
// library is read back from them as data/library.ts reads it. Test code only.
import type { Row } from '@saver/extension/sync/merge';
import { Organizer } from '@/core/organize';
import { LibraryIndex } from '@/core/scope';
import { StackIndex, Stacker } from '@/core/stacks';
import { offlineAccount, seed } from './account';

const USER = '01920000-0000-7000-8000-0000000000ab';
const T0 = Date.parse('2026-12-01T10:00:00Z');

export interface LibrarySeed {
  /** Item ids, each a live picture. */
  items: string[];
  /** Collection id to its name. */
  collections?: Record<string, string>;
  /** Item id to the collections it is in. */
  memberships?: Record<string, string[]>;
}

export async function libraryApp(start: LibrarySeed) {
  const { account } = await offlineAccount(USER, T0);
  const rows: { entity: string; row: Row }[] = [];
  start.items.forEach((id, i) =>
    rows.push({
      entity: 'items',
      row: {
        id,
        type: 'image',
        title: id,
        created_at: new Date(T0 - i * 60_000).toISOString(),
        deleted_at: null,
        purged_at: null,
        captured_by: 'web',
        favorite: false,
        archived: false,
        pin_key: null,
        field_versions: {},
      } as Row,
    }),
  );
  for (const [id, name] of Object.entries(start.collections ?? {})) {
    rows.push({
      entity: 'collections',
      row: { id, name, parent_id: null, sort_key: id, deleted_at: null, field_versions: {} } as Row,
    });
  }
  let n = 0;
  for (const [itemId, ids] of Object.entries(start.memberships ?? {})) {
    for (const collectionId of ids) {
      rows.push({
        entity: 'item_collections',
        row: {
          id: `m${(n += 1)}`,
          item_id: itemId,
          collection_id: collectionId,
          added_at: new Date(T0).toISOString(),
          deleted_at: null,
          field_versions: {},
        } as Row,
      });
    }
  }
  await seed(account, rows);
  const organize = new Organizer(account);
  const stacker = new Stacker(account);
  const store = account.store;

  /** The library as the views read it now. */
  const read = async () => {
    const items = await store.rows('items');
    const index = new LibraryIndex({
      items,
      collections: await store.rows('collections'),
      item_collections: await store.rows('item_collections'),
      item_tags: await store.rows('item_tags'),
      reading_content: [],
    });
    return {
      ready: true,
      index,
      assets: new Map(),
      stacks: new StackIndex(await store.rows('stacks'), items),
      rules: [],
    };
  };
  const row = async (id: string) => (await store.row('items', id))!;
  /** The live collections the item is in, by id. */
  const collectionsOf = async (id: string) =>
    (await store.rowsOfItem('item_collections', id))
      .filter((r) => r.deleted_at == null)
      .map((r) => r.collection_id as string)
      .sort();
  const stackOf = async (id: string) => ((await row(id)).stack_id as string | null) ?? null;
  return { account, organize, stacker, store, read, row, collectionsOf, stackOf };
}
