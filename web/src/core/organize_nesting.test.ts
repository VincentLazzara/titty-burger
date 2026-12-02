// vitest:organize_nesting (WP-10.31, ADR-0018 §1): the organizer nests at any depth and refuses
// what the server refuses: a cycle (`nesting_cycle`) and a level past MAX_COLLECTION_DEPTH
// (`nesting_too_deep`), on create and on move, writing nothing.
import { describe, expect, it } from 'vitest';
import { offlineAccount, seed } from '../test/account';
import { buildHierarchy, MAX_COLLECTION_DEPTH } from './hierarchy';
import { Organizer } from './organize';

const USER = '01920000-0000-7000-8000-00000000000f';
const cid = (i: number) => `01920000-0000-7000-8000-${(0xc00 + i).toString(16).padStart(12, '0')}`;

async function chain(levels: number) {
  const { account } = await offlineAccount(USER);
  await seed(
    account,
    Array.from({ length: levels }, (_, i) => ({
      entity: 'collections',
      row: {
        id: cid(i),
        name: `Level ${i}`,
        parent_id: i ? cid(i - 1) : null,
        sort_key: 'V',
        deleted_at: null,
        field_versions: {},
      },
    })),
  );
  return { account, organize: new Organizer(account) };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { code?: string }) => e.code ?? 'error',
  );

describe('nesting through the organizer', () => {
  it('creates and moves at depth 3', async () => {
    const { account, organize } = await chain(3);
    const deep = await organize.createCollection('Drawer', cid(2));
    const other = await organize.createCollection('Shelf');
    await organize.setCollectionParent(other, deep);
    const h = buildHierarchy(await account.store.rows('collections'));
    expect(h.depth(deep)).toBe(3);
    expect(h.depth(other)).toBe(4);
  });

  it('refuses a cycle', async () => {
    const { organize } = await chain(3);
    expect(await code(organize.setCollectionParent(cid(0), cid(2)))).toBe('nesting_cycle');
  });

  it('refuses a level past the server’s bound, on create and on move, and writes nothing', async () => {
    const { account, organize } = await chain(MAX_COLLECTION_DEPTH + 1);
    const before = JSON.stringify(await account.store.rows('collections'));
    expect(await code(organize.createCollection('Too deep', cid(MAX_COLLECTION_DEPTH)))).toBe(
      'nesting_too_deep',
    );
    const root = await organize.createCollection('Root');
    const after = JSON.stringify(
      (await account.store.rows('collections')).filter((c) => c.id !== root),
    );
    expect(after).toBe(before);
    expect(await code(organize.setCollectionParent(cid(0), root))).toBe('nesting_too_deep');
    expect(await code(organize.createCollection('Fits', cid(MAX_COLLECTION_DEPTH - 1)))).toBeNull();
  });
});
