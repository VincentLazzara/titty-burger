// vitest:stack_move (AU-2, audit P8 "two lists, one index"): a stack's sheet shows its members
// cover first, while stack_key orders them without the cover. A move names the member it goes
// before in the order shown, and the model applies it to that same order. Property: for random
// stack orders (keyless members, equal keys, keys near the length limit), covers and moves, the
// order shown after the move is the order intended, and Undo restores the keys, the cover and the
// order exactly. The audit's own steps run through the Stacker on an offline account.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { offlineAccount, seed } from '../test/account';
import { MAX_STACK_KEY_LENGTH, Stacker, planMove, shownOrder, type StackMoveUndo } from './stacks';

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

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function randomKey(r: () => number): string | null {
  const roll = r();
  if (roll < 0.12) return null; // keyless: sorts last, by id
  const length = roll < 0.2 ? MAX_STACK_KEY_LENGTH - 1 : 1 + Math.floor(r() * 3);
  let key = '';
  for (let i = 0; i < length; i++) key += DIGITS[Math.floor(r() * DIGITS.length)];
  return key.replace(/0+$/, '') || 'V';
}

/** The move the sheet makes: `id` to `index` of the order shown, as its neighbour after. */
function moveTo(order: readonly string[], id: string, index: number): string[] {
  const rest = order.filter((x) => x !== id);
  const at = Math.min(Math.max(index, 0), rest.length);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

interface Case {
  stack: Row;
  members: Row[];
  item: string;
  index: number;
}
function randomCase(r: () => number): Case {
  const n = 2 + Math.floor(r() * 6);
  const ids = Array.from({ length: n }, (_, i) => `m${String.fromCharCode(97 + i)}`);
  const members: Row[] = ids.map((id) => ({ id, stack_id: 's', stack_key: randomKey(r) }));
  // Some members share a key (ties go by id).
  if (n > 2 && r() < 0.2) members[1].stack_key = members[2].stack_key;
  const coverRoll = r();
  const cover =
    coverRoll < 0.25 ? null : coverRoll < 0.3 ? 'gone' : ids[Math.floor(r() * ids.length)];
  return {
    stack: { id: 's', cover_item_id: cover },
    members,
    item: ids[Math.floor(r() * n)],
    index: Math.floor(r() * n),
  };
}

function applyPlan(c: Case, plan: ReturnType<typeof planMove>) {
  const members = c.members.map((m) =>
    plan && m.id in plan.keys ? { ...m, stack_key: plan.keys[m.id] } : m,
  );
  const stack = plan?.cover !== undefined ? { ...c.stack, cover_item_id: plan.cover } : c.stack;
  return { stack, members };
}

describe('planMove', () => {
  it('shows the intended order after any move, and Undo restores it exactly (2000 cases)', () => {
    const r = rng(20261129);
    for (let run = 0; run < 2000; run++) {
      const c = randomCase(r);
      const shown = shownOrder(c.stack, c.members);
      const intended = moveTo(shown, c.item, c.index);
      const before = intended[intended.indexOf(c.item) + 1] ?? null;
      const plan = planMove(c.stack, c.members, c.item, before);
      const after = applyPlan(c, plan);
      const label = JSON.stringify({ run, c, before, plan });
      expect(shownOrder(after.stack, after.members), label).toEqual(intended);
      if (intended.join() === shown.join()) expect(plan, label).toBeNull();
      for (const [id, key] of Object.entries(plan?.keys ?? {})) {
        expect(key.length, label).toBeLessThanOrEqual(MAX_STACK_KEY_LENGTH);
        // No write that changes nothing.
        expect(key, label).not.toBe(c.members.find((m) => m.id === id)!.stack_key);
      }
      // The first member is the one on top: with a cover before, the cover is the first after.
      const coverBefore = c.members.some((m) => m.id === c.stack.cover_item_id);
      if (coverBefore) expect(after.stack.cover_item_id, label).toBe(intended[0]);
      else expect(after.stack.cover_item_id, label).toBe(c.stack.cover_item_id);
      // Undo: what the move replaced, where it still holds what the move wrote (all of it here).
      const undo: StackMoveUndo = { keys: {} };
      for (const [id, now] of Object.entries(plan?.keys ?? {})) {
        const was = (c.members.find((m) => m.id === id)!.stack_key as string | null) ?? null;
        undo.keys[id] = { was, now };
      }
      if (plan?.cover !== undefined)
        undo.cover = { was: c.stack.cover_item_id as string | null, now: plan.cover };
      const back = {
        stack: undo.cover ? { ...after.stack, cover_item_id: undo.cover.was } : after.stack,
        members: after.members.map((m) =>
          m.id in undo.keys && m.stack_key === undo.keys[m.id].now
            ? { ...m, stack_key: undo.keys[m.id].was }
            : m,
        ),
      };
      expect(back.members, label).toEqual(c.members);
      expect(back.stack, label).toEqual(c.stack);
      expect(shownOrder(back.stack, back.members), label).toEqual(shown);
    }
  });

  it('keys only the moved member while the cover stays on top', () => {
    const members = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, stack_key: 'FGHI'[i] }));
    // Shown: c, a, b, d. Move d before b: c, a, d, b.
    const plan = planMove({ id: 's', cover_item_id: 'c' }, members, 'd', 'b');
    expect(plan).toEqual({ keys: { d: expect.any(String) } });
  });

  it('makes the member moved first the cover; moving the cover lower makes the new first it', () => {
    const members = ['a', 'b', 'c'].map((id, i) => ({ id, stack_key: 'FGH'[i] }));
    const stack = { id: 's', cover_item_id: 'b' };
    // Shown b, a, c. c before b: c is on top.
    expect(planMove(stack, members, 'c', 'b')).toMatchObject({ cover: 'c' });
    // b last: a is on top.
    expect(planMove(stack, members, 'b', null)).toMatchObject({ cover: 'a' });
  });
});

describe('Stacker.move with a cover (the audit steps)', () => {
  const user = '01920000-0000-7000-8000-00000000beef';
  const T0 = Date.parse('2026-11-29T10:00:00Z');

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
        },
      })),
    );
    return { ...off, stacker: new Stacker(off.account) };
  }
  async function shown(acc: Awaited<ReturnType<typeof setup>>, stackId: string) {
    const stack = (await acc.account.store.row('stacks', stackId)) ?? undefined;
    const rows = (await acc.account.store.rows('items')).filter(
      (m) => m.stack_id === stackId && m.deleted_at == null,
    );
    return shownOrder(stack, rows);
  }
  /** The sheet's Alt+← / Alt+→ on `id`: its neighbour after, in the order shown. */
  async function step(
    acc: Awaited<ReturnType<typeof setup>>,
    stackId: string,
    id: string,
    by: number,
  ) {
    const order = await shown(acc, stackId);
    const next = moveTo(order, id, order.indexOf(id) + by);
    return { next, undo: await acc.stacker.move(stackId, id, next[next.indexOf(id) + 1] ?? null) };
  }

  it('Show on top, then Alt+← on two members: each move stays, ⌘Z puts each back', async () => {
    const acc = await setup(['D', 'C', 'B', 'A']);
    const s = await acc.stacker.create(['D', 'C', 'B', 'A']);
    expect(await shown(acc, s)).toEqual(['D', 'C', 'B', 'A']);
    await acc.stacker.setCover(s, 'B');
    expect(await shown(acc, s)).toEqual(['B', 'D', 'C', 'A']);

    const first = await step(acc, s, 'A', -1);
    expect(first.next).toEqual(['B', 'D', 'A', 'C']);
    expect(await shown(acc, s)).toEqual(first.next);
    const second = await step(acc, s, 'C', -1);
    expect(second.next).toEqual(['B', 'D', 'C', 'A']);
    expect(await shown(acc, s)).toEqual(second.next);
    const third = await step(acc, s, 'C', -1);
    expect(await shown(acc, s)).toEqual(['B', 'C', 'D', 'A']);

    await acc.stacker.restore(s, third.undo!);
    expect(await shown(acc, s)).toEqual(['B', 'D', 'C', 'A']);
    await acc.stacker.restore(s, second.undo!);
    expect(await shown(acc, s)).toEqual(['B', 'D', 'A', 'C']);
    await acc.stacker.restore(s, first.undo!);
    expect(await shown(acc, s)).toEqual(['B', 'D', 'C', 'A']);
  });

  it('moving a member above the cover makes it the cover; Undo brings the old one back', async () => {
    const acc = await setup(['D', 'C', 'B', 'A']);
    const s = await acc.stacker.create(['D', 'C', 'B', 'A']);
    await acc.stacker.setCover(s, 'B');
    const up = await step(acc, s, 'D', -1);
    expect(await shown(acc, s)).toEqual(['D', 'B', 'C', 'A']);
    expect((await acc.account.store.row('stacks', s))?.cover_item_id).toBe('D');
    await acc.stacker.restore(s, up.undo!);
    expect((await acc.account.store.row('stacks', s))?.cover_item_id).toBe('B');
    expect(await shown(acc, s)).toEqual(['B', 'D', 'C', 'A']);
    // The cover moved lower: the new first member is the cover.
    await step(acc, s, 'B', 2);
    expect(await shown(acc, s)).toEqual(['D', 'C', 'B', 'A']);
    expect((await acc.account.store.row('stacks', s))?.cover_item_id).toBe('D');
  });

  it('Undo keeps a newer change: a key or a cover set since the move stays', async () => {
    const acc = await setup(['D', 'C', 'B', 'A']);
    const s = await acc.stacker.create(['D', 'C', 'B', 'A']);
    await acc.stacker.setCover(s, 'B');
    const up = await step(acc, s, 'D', -1);
    const rekeyed = Object.keys(up.undo!.keys);
    expect(rekeyed.length).toBeGreaterThan(0);
    // Another device (or another action) re-keys a member and picks a new cover after the move.
    await acc.account.write('items', rekeyed[0], { stack_key: 'zz' });
    await acc.stacker.setCover(s, 'A');
    await acc.stacker.restore(s, up.undo!);
    expect((await acc.account.store.row('items', rekeyed[0]))?.stack_key).toBe('zz');
    expect((await acc.account.store.row('stacks', s))?.cover_item_id).toBe('A');
  });

  it('random moves through the engine match the order intended, and undo all the way back', async () => {
    const r = rng(7);
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const acc = await setup(ids);
    const s = await acc.stacker.create(ids);
    await acc.stacker.setCover(s, 'c');
    const start = await shown(acc, s);
    const undos: StackMoveUndo[] = [];
    const seen: string[][] = [start];
    for (let i = 0; i < 40; i++) {
      const order = await shown(acc, s);
      const id = order[Math.floor(r() * order.length)];
      const next = moveTo(order, id, Math.floor(r() * order.length));
      const undo = await acc.stacker.move(s, id, next[next.indexOf(id) + 1] ?? null);
      expect(await shown(acc, s)).toEqual(next);
      if (undo) {
        undos.push(undo);
        seen.push(next);
      }
    }
    while (undos.length) {
      await acc.stacker.restore(s, undos.pop()!);
      seen.pop();
      expect(await shown(acc, s)).toEqual(seen.at(-1));
    }
    expect(await shown(acc, s)).toEqual(start);
  });
});
