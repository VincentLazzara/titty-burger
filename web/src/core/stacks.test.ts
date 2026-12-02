// vitest:stacks (WP-10.24, R-25, R-26, ADR-0016): a stack collapses to one entry only while two or
// more of its live members are in view and no search or filter is active; underfilled and deleted
// stacks are hidden on read; members follow stack_key; flattenEntries gives the overlay's order;
// Create, Add, Remove, Move, Rename, Promote, Unstack and Delete write the expected rows, each in
// one engine transaction, and the client that leaves a stack underfilled settles it.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { uuidV5 } from '@saver/extension/sync/tags';
import { offlineAccount, seed } from '../test/account';
import { Organizer } from './organize';
import {
  NS_STACK,
  StackIndex,
  Stacker,
  collapseStacks,
  flattenEntries,
  promotedCollectionId,
  stackHandle,
  type Entry,
} from './stacks';

const T0 = Date.parse('2026-11-08T10:00:00Z');
let n = 0;
function item(id: string, extra: Partial<Row> = {}): Row {
  n += 1;
  return {
    id,
    type: 'image',
    created_at: new Date(T0 - n * 60_000).toISOString(),
    deleted_at: null,
    purged_at: null,
    ...extra,
  };
}
const stack = (id: string, extra: Partial<Row> = {}): Row => ({
  id,
  origin: 'manual',
  deleted_at: null,
  ...extra,
});
const shape = (entries: Entry[]) =>
  entries.map((e) => (e.kind === 'item' ? e.item.id : `[${e.members.map((m) => m.id).join(',')}]`));

describe('collapseStacks', () => {
  const items = [
    item('a'),
    item('b', { stack_id: 's1', stack_key: 'k' }),
    item('c'),
    item('d', { stack_id: 's1', stack_key: 'V' }),
    item('e', { stack_id: 's1', stack_key: 't' }),
    item('f', { stack_id: 's2', stack_key: 'V' }),
  ];
  const index = new StackIndex([stack('s1'), stack('s2')], items);

  it('collapses a stack at its first member, members by stack_key', () => {
    expect(shape(collapseStacks(items, index, { active: true }))).toEqual([
      'a',
      '[d,b,e]',
      'c',
      'f',
    ]);
  });

  it('shows members one by one with a search or filter', () => {
    expect(shape(collapseStacks(items, index, { active: false }))).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
    ]);
  });

  it('needs two live members in view', () => {
    const view = items.filter((i) => i.id !== 'b' && i.id !== 'e');
    expect(shape(collapseStacks(view, index, { active: true }))).toEqual(['a', 'c', 'd', 'f']);
    expect(
      shape(collapseStacks(items, index, { active: true, inView: new Set(['a', 'b', 'd']) })),
    ).toEqual(['a', '[d,b]', 'c', 'e', 'f']);
  });

  it('hides underfilled and deleted stacks on read', () => {
    const rows = [
      item('a', { stack_id: 's3', stack_key: 'V' }),
      item('b', { stack_id: 's3', stack_key: 'k', deleted_at: '2026-11-08T09:00:00Z' }),
      item('c', { stack_id: 's4', stack_key: 'V' }),
      item('d', { stack_id: 's4', stack_key: 'k' }),
      item('e', { stack_id: 's5', stack_key: 'V' }),
      item('f', { stack_id: 's5', stack_key: 'k' }),
    ];
    const ix = new StackIndex(
      [stack('s3'), stack('s4', { deleted_at: '2026-11-08T09:00:00Z' })],
      rows,
    );
    const live = rows.filter((r) => !r.deleted_at);
    // s3 has one live member, s4 is deleted, s5's row has not arrived: each shows its items.
    expect(shape(collapseStacks(live, ix, { active: true }))).toEqual(['a', 'c', 'd', 'e', 'f']);
    expect(ix.shown('s3')).toBe(false);
    expect(ix.members('s3').map((m) => m.id)).toEqual(['a']);
  });

  it('puts the cover first when it is in view', () => {
    const ix = new StackIndex([stack('s1', { cover_item_id: 'e' })], items);
    expect(shape(collapseStacks(items, ix, { active: true }))).toEqual(['a', '[e,d,b]', 'c', 'f']);
  });

  it('flattens entries in the order the overlay pages through', () => {
    const entries = collapseStacks(items, index, { active: true });
    expect(flattenEntries(entries).map((r) => r.id)).toEqual(['a', 'd', 'b', 'e', 'c', 'f']);
  });

  it('names a post stack by the handle in its URL', () => {
    expect(
      stackHandle(stack('p', { origin: 'post', source_url: 'https://x.com/nasa/status/1' })),
    ).toBe('@nasa');
    expect(
      stackHandle(
        stack('p', { origin: 'post', source_url: 'https://www.threads.com/@zuck/post/C9xYz' }),
      ),
    ).toBe('@zuck');
    expect(
      stackHandle(
        stack('p', { origin: 'post', source_url: 'https://www.instagram.com/p/C9aBcDeFgHi/' }),
      ),
    ).toBe(null);
    expect(stackHandle(stack('m'))).toBe(null);
  });
});

describe('Stacker', () => {
  const user = '01920000-0000-7000-8000-00000000beef';
  async function setup(ids: string[]) {
    const off = await offlineAccount(user, T0);
    await seed(
      off.account,
      ids.map((id) => ({
        entity: 'items',
        row: { ...item(id), captured_by: 'web', field_versions: {} },
      })),
    );
    return { ...off, stacker: new Stacker(off.account) };
  }
  const rowOf = (acc: Awaited<ReturnType<typeof setup>>, entity: string, id: string) =>
    acc.account.store.row(entity, id);
  const members = async (acc: Awaited<ReturnType<typeof setup>>, stackId: string) => {
    const rows = (await acc.account.store.rows('items')).filter(
      (r) => r.stack_id === stackId && r.deleted_at == null,
    );
    return new StackIndex([(await rowOf(acc, 'stacks', stackId))!], rows)
      .members(stackId)
      .map((r) => r.id);
  };
  const outbox = async (acc: Awaited<ReturnType<typeof setup>>) =>
    (await acc.account.store.db.outbox.toArray()).map((o) => `${o.entity}:${o.op}`);

  it('creates a manual stack from the target and the dragged card, in one transaction', async () => {
    const acc = await setup(['a', 'b', 'c']);
    const id = await acc.stacker.create(['b', 'a'], { name: '  Lamps ' });
    expect(await rowOf(acc, 'stacks', id)).toMatchObject({ origin: 'manual', name: 'Lamps' });
    expect(await members(acc, id)).toEqual(['b', 'a']);
    expect(await outbox(acc)).toEqual(['stacks:upsert', 'items:upsert', 'items:upsert']);
  });

  it('adds at the end, moves, removes and settles the stack it leaves', async () => {
    const acc = await setup(['a', 'b', 'c', 'd']);
    const s1 = await acc.stacker.create(['a', 'b']);
    await acc.stacker.add(s1, ['c']);
    expect(await members(acc, s1)).toEqual(['a', 'b', 'c']);
    await acc.stacker.move(s1, 'c', 'a');
    expect(await members(acc, s1)).toEqual(['c', 'a', 'b']);
    // b joins another stack: s1 keeps two.
    const s2 = await acc.stacker.create(['d', 'b']);
    expect(await members(acc, s1)).toEqual(['c', 'a']);
    expect(await members(acc, s2)).toEqual(['d', 'b']);
    // Removing c leaves a alone: the stack goes and a's stack_id is cleared.
    await acc.stacker.remove(['c']);
    expect((await rowOf(acc, 'stacks', s1))?.deleted_at).not.toBeNull();
    expect(await rowOf(acc, 'items', 'a')).toMatchObject({ stack_id: null, stack_key: null });
    expect(await rowOf(acc, 'items', 'c')).toMatchObject({ stack_id: null, stack_key: null });
  });

  it('settles a stack when a member goes to Trash', async () => {
    const acc = await setup(['a', 'b']);
    const s = await acc.stacker.create(['a', 'b']);
    await acc.stacker.settleAfterTrash(['b']);
    expect((await rowOf(acc, 'stacks', s))?.deleted_at).toBeNull();
    await acc.account.delete('items', 'b');
    await acc.stacker.settleAfterTrash(['b']);
    expect((await rowOf(acc, 'stacks', s))?.deleted_at).not.toBeNull();
    expect((await rowOf(acc, 'items', 'a'))?.stack_id).toBeNull();
  });

  it('settles through the organize actions: Move to Trash and Delete now', async () => {
    const acc = await setup(['a', 'b', 'c', 'd']);
    const s1 = await acc.stacker.create(['a', 'b']);
    const s2 = await acc.stacker.create(['c', 'd']);
    const organizer = new Organizer(acc.account);
    await organizer.moveToTrash(['a']);
    expect((await rowOf(acc, 'stacks', s1))?.deleted_at).not.toBeNull();
    expect((await rowOf(acc, 'items', 'b'))?.stack_id).toBeNull();
    await organizer.purge(['c']);
    expect((await rowOf(acc, 'stacks', s2))?.deleted_at).not.toBeNull();
    expect((await rowOf(acc, 'items', 'd'))?.stack_id).toBeNull();
  });

  it('renames: blank clears the name', async () => {
    const acc = await setup(['a', 'b']);
    const s = await acc.stacker.create(['a', 'b'], { name: 'One' });
    await acc.stacker.rename(s, '   ');
    expect((await rowOf(acc, 'stacks', s))?.name).toBeNull();
    await acc.stacker.rename(s, 'Two');
    expect((await rowOf(acc, 'stacks', s))?.name).toBe('Two');
  });

  it('unstacks: the items stay, the stack goes', async () => {
    const acc = await setup(['a', 'b', 'c']);
    const s = await acc.stacker.create(['a', 'b', 'c']);
    const before = (await outbox(acc)).length;
    await acc.stacker.unstack(s);
    expect((await rowOf(acc, 'stacks', s))?.deleted_at).not.toBeNull();
    for (const id of ['a', 'b', 'c']) {
      expect(await rowOf(acc, 'items', id)).toMatchObject({ stack_id: null, deleted_at: null });
    }
    expect((await outbox(acc)).slice(before)).toEqual([
      'items:upsert',
      'items:upsert',
      'items:upsert',
      'stacks:delete',
    ]);
  });

  it('promotes to a collection whose id every browser derives, then the stack goes', async () => {
    const acc = await setup(['a', 'b']);
    const s = await acc.stacker.create(['a', 'b'], { name: 'Lisbon' });
    const collectionId = await acc.stacker.promote(s, 'Lisbon trip');
    expect(collectionId).toBe(uuidV5(NS_STACK, s));
    expect(promotedCollectionId(s)).toBe(collectionId);
    expect(await rowOf(acc, 'collections', collectionId)).toMatchObject({ name: 'Lisbon trip' });
    const adds = (await acc.account.store.rows('item_collections')).filter(
      (r) => r.collection_id === collectionId,
    );
    expect(adds.map((r) => r.item_id).sort()).toEqual(['a', 'b']);
    expect((await rowOf(acc, 'stacks', s))?.deleted_at).not.toBeNull();
    expect((await rowOf(acc, 'items', 'a'))?.stack_id).toBeNull();
  });

  it('deletes the stack and its items to Trash', async () => {
    const acc = await setup(['a', 'b', 'c']);
    const s = await acc.stacker.create(['a', 'b']);
    await acc.stacker.deleteWithItems(s);
    expect((await rowOf(acc, 'stacks', s))?.deleted_at).not.toBeNull();
    expect((await rowOf(acc, 'items', 'a'))?.deleted_at).not.toBeNull();
    expect((await rowOf(acc, 'items', 'b'))?.deleted_at).not.toBeNull();
    expect((await rowOf(acc, 'items', 'c'))?.deleted_at).toBeNull();
  });

  it('refuses a stack of fewer than two items', async () => {
    const acc = await setup(['a']);
    await expect(acc.stacker.create(['a', 'a'])).rejects.toThrow();
  });
});
