// vitest:stack_take (round 2, 2026-11-29: "a stack sheet's members can't be dragged out of the
// stack"): a member dragged out of the sheet leaves its stack, and Undo puts it back. Undo writes
// back only what still holds what the take wrote: a member stacked elsewhere since stays there.
// A stack left with one member goes (R-26); its Undo makes the stack again with its members in
// their order, its name and its cover, so the sheet shows what it showed. Property: for random
// stacks (keyless members, equal keys), covers and takes, the members left keep their order, and
// one Undo restores the order shown exactly.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { offlineAccount, seed } from '../test/account';
import { Stacker, shownOrder, stackName } from './stacks';

const user = '01920000-0000-7000-8000-00000000cafe';
const T0 = Date.parse('2026-11-29T10:00:00Z');

/** mulberry32: the same cases on every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function setup(ids: string[]) {
  const off = await offlineAccount(user, T0);
  await seed(
    off.account,
    ids.map((id, i) => ({
      entity: 'items',
      row: {
        id,
        type: 'note',
        created_at: new Date(T0 - i * 60_000).toISOString(),
        deleted_at: null,
        purged_at: null,
        captured_by: 'web',
        field_versions: {},
      } as Row,
    })),
  );
  return { ...off, stacker: new Stacker(off.account) };
}
type Acc = Awaited<ReturnType<typeof setup>>;

/** The live stacks an item set is in, and each one's order shown. */
async function shown(acc: Acc, stackId: string): Promise<string[]> {
  const stack = (await acc.account.store.row('stacks', stackId)) ?? undefined;
  if (!stack || stack.deleted_at != null) return [];
  const rows = (await acc.account.store.rows('items')).filter(
    (m) => m.stack_id === stackId && m.deleted_at == null,
  );
  return rows.length >= 2 ? shownOrder(stack, rows) : [];
}
const stackOf = async (acc: Acc, id: string) =>
  ((await acc.account.store.row('items', id))?.stack_id as string | null | undefined) ?? null;

describe('Stacker.takeOut and putBack', () => {
  it('takes a member out of its stack and Undo puts it back in its place', async () => {
    const acc = await setup(['a', 'b', 'c', 'd']);
    const s = await acc.stacker.create(['a', 'b', 'c', 'd'], { name: 'Lamps' });
    const undo = await acc.stacker.takeOut(s, ['b']);
    expect(undo).not.toBeNull();
    expect(await stackOf(acc, 'b')).toBeNull();
    expect(await shown(acc, s)).toEqual(['a', 'c', 'd']);
    expect(await acc.stacker.putBack(undo!)).toBe(s);
    expect(await shown(acc, s)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('puts the cover back on top', async () => {
    const acc = await setup(['a', 'b', 'c']);
    const s = await acc.stacker.create(['a', 'b', 'c']);
    await acc.stacker.setCover(s, 'c');
    expect(await shown(acc, s)).toEqual(['c', 'a', 'b']);
    const undo = await acc.stacker.takeOut(s, ['c']);
    expect(await shown(acc, s)).toEqual(['a', 'b']);
    await acc.stacker.putBack(undo!);
    expect(await shown(acc, s)).toEqual(['c', 'a', 'b']);
  });

  it('a stack left with one member goes; Undo makes it again with its name, cover and order', async () => {
    const acc = await setup(['a', 'b']);
    const s = await acc.stacker.create(['a', 'b'], { name: 'Pair' });
    await acc.stacker.setCover(s, 'b');
    const undo = await acc.stacker.takeOut(s, ['a']);
    expect(undo?.dissolved).toEqual({
      name: 'Pair',
      origin: 'manual',
      sourceUrl: null,
      cover: 'b',
      order: ['a', 'b'],
    });
    // R-26: the stack row goes and the last member's stack_id is cleared.
    expect((await acc.account.store.row('stacks', s))?.deleted_at).not.toBeNull();
    expect(await stackOf(acc, 'b')).toBeNull();
    const again = await acc.stacker.putBack(undo!);
    expect(again).not.toBeNull();
    expect(again).not.toBe(s);
    expect(await shown(acc, again!)).toEqual(['b', 'a']);
    expect((await acc.account.store.row('stacks', again!))?.name).toBe('Pair');
  });

  it('a post stack that went comes back a post stack: its handle, not a fixed name', async () => {
    // Round 2 review: Undo made a manual stack named "@lumen", which lost the post's link.
    const acc = await setup(['a', 'b']);
    const s = '01920000-0000-5000-8000-00000000beef';
    const url = 'https://x.com/lumen/status/123';
    await acc.account.write('stacks', s, { origin: 'post', source_url: url });
    await acc.account.write('items', 'a', { stack_id: s, stack_key: 'F' });
    await acc.account.write('items', 'b', { stack_id: s, stack_key: 'G' });
    const undo = await acc.stacker.takeOut(s, ['b']);
    expect(undo?.dissolved).toMatchObject({ name: null, origin: 'post', sourceUrl: url });
    const again = await acc.stacker.putBack(undo!);
    // A new row (a deleted one can't be made live again: the server restores items only).
    expect(again).not.toBe(s);
    const row = (await acc.account.store.row('stacks', again!))!;
    expect({ origin: row.origin, source_url: row.source_url, name: row.name ?? null }).toEqual({
      origin: 'post',
      source_url: url,
      name: null,
    });
    expect(stackName(row)).toBe('@lumen');
    expect(await shown(acc, again!)).toEqual(['a', 'b']);
  });

  it('Undo keeps a newer change: a member stacked elsewhere since stays there', async () => {
    const acc = await setup(['a', 'b', 'c', 'x', 'y']);
    const s = await acc.stacker.create(['a', 'b', 'c']);
    const undo = await acc.stacker.takeOut(s, ['b']);
    const other = await acc.stacker.create(['x', 'b', 'y']);
    await acc.stacker.putBack(undo!);
    expect(await stackOf(acc, 'b')).toBe(other);
    expect(await shown(acc, s)).toEqual(['a', 'c']);
  });

  it('returns null when nothing was in the stack', async () => {
    const acc = await setup(['a', 'b', 'z']);
    const s = await acc.stacker.create(['a', 'b']);
    expect(await acc.stacker.takeOut(s, ['z'])).toBeNull();
    expect(await shown(acc, s)).toEqual(['a', 'b']);
  });

  it('property: the members left keep their order, one Undo restores the order shown', async () => {
    const r = rng(20261129);
    const N = 8;
    const ids = Array.from({ length: N }, (_, i) => `m${i}`);
    const acc = await setup(ids);
    for (let n = 0; n < 120; n++) {
      // A fresh stack of 2..N random members with random keys (some keyless, some equal).
      const size = 2 + Math.floor(r() * (N - 1));
      const members = [...ids].sort(() => r() - 0.5).slice(0, size);
      const s = await acc.stacker.create(members);
      for (const id of members) {
        const roll = r();
        const key = roll < 0.12 ? null : roll < 0.25 ? 'k' : ['F', 'G', 'H', 'V', 'k', 't'][n % 6];
        if (r() < 0.5) await acc.account.write('items', id, { stack_key: key });
      }
      const cover = r() < 0.5 ? members[Math.floor(r() * size)] : null;
      if (cover) await acc.stacker.setCover(s, cover);
      const before = await shown(acc, s);
      const take = before.filter(() => r() < 0.3);
      if (!take.length) take.push(before[Math.floor(r() * before.length)]);
      const undo = await acc.stacker.takeOut(s, take);
      const left = before.filter((id) => !take.includes(id));
      // The members left keep their order (the stack shows them only when two or more are left).
      expect(await shown(acc, s)).toEqual(left.length >= 2 ? left : []);
      for (const id of take) expect(await stackOf(acc, id)).toBeNull();
      const back = await acc.stacker.putBack(undo!);
      expect(await shown(acc, back!)).toEqual(before);
      // Next case: every member leaves (Unstack), so each case starts from no stack.
      await acc.stacker.unstack(back!);
    }
  }, 60_000);
});
