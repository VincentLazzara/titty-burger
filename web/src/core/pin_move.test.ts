// vitest:pin_move (audit P8, found by the AU-2 sweep): a collection's pinned strip shows only some
// pins, and the library's list of pins leaves out rows without a type, while the model orders
// every pinned row. The strip names the neighbour it dropped by (movePinBeside), and the model
// finds it in its own order: an index translated through the library's list put a pin one place
// off, or back where it was.
import { describe, expect, it } from 'vitest';
import { offlineAccount, seed } from '../test/account';
import { Organizer } from './organize';
import { compareKeys } from './sortKey';

const T0 = Date.parse('2026-11-29T10:00:00Z');

async function setup() {
  const off = await offlineAccount('01920000-0000-7000-8000-00000000beef', T0);
  const item = (id: string, pin_key: string) => ({
    entity: 'items',
    row: { id, type: 'note', pin_key, deleted_at: null, purged_at: null, field_versions: {} },
  });
  await seed(off.account, [
    item('a', 'F'),
    // A pinned row this browser knows only in part: no type, so no tile in any strip.
    { entity: 'items', row: { id: 'x', pin_key: 'G' } },
    item('b', 'H'),
    item('c', 'I'),
  ]);
  return { ...off, organize: new Organizer(off.account) };
}

async function pinOrder(acc: Awaited<ReturnType<typeof setup>>, shownOnly = false) {
  return (await acc.account.store.rows('items'))
    .filter((r) => r.pin_key != null && (!shownOnly || r.type != null))
    .sort((p, q) => compareKeys(String(p.pin_key), String(q.pin_key)) || compareKeys(p.id, q.id))
    .map((r) => r.id);
}

describe('movePinBeside', () => {
  it('drops a pin before the one named, in the model’s order of every pin', async () => {
    const acc = await setup();
    // The strip shows a, b, c; a is dropped between b and c.
    await acc.organize.movePinBeside('a', { before: 'c' });
    expect(await pinOrder(acc, true)).toEqual(['b', 'a', 'c']);
    expect(await pinOrder(acc)).toEqual(['x', 'b', 'a', 'c']);
    acc.account.close();
  });

  it('(the bug) the index the strip used to send lands elsewhere in the model’s list', async () => {
    const acc = await setup();
    // 1: after b among the pins the strip knows (a left out); the model's list also holds x.
    await acc.organize.movePin('a', 1);
    expect(await pinOrder(acc, true)).toEqual(['a', 'b', 'c']);
    acc.account.close();
  });

  it('drops after the last pin shown, and moves nothing beside a pin that is gone', async () => {
    const acc = await setup();
    await acc.organize.movePinBeside('a', { after: 'c' });
    expect(await pinOrder(acc, true)).toEqual(['b', 'c', 'a']);
    await acc.organize.movePinBeside('b', { before: 'nope' });
    expect(await pinOrder(acc, true)).toEqual(['b', 'c', 'a']);
    acc.account.close();
  });
});
