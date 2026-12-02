// vitest:plan (user 2026-11-07): the priority list on the web, as SaverCore `setPlanTier` and
// `setPlanBids` write it: one entry per item (NS_PLAN_ENTRY id), a tier and a sort key inside it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { offlineAccount, seed } from '../test/account';
import { compareKeys } from './sortKey';
import { planEntryId, PlanEditor, planTiers } from './plan';

const USER = '01920000-0000-7000-8000-00000000000f';
const ids = ['a', 'b', 'c', 'd'].map((x) => `01920000-0000-7000-8000-0000000000${x}1`);
const item = (id: string) => ({
  entity: 'items',
  row: { id, type: 'auction', title: id, deleted_at: null, purged_at: null, field_versions: {} },
});

async function editor() {
  const { account } = await offlineAccount(USER);
  await seed(account, ids.map(item));
  return { account, plan: new PlanEditor(account) };
}

async function order(account: Awaited<ReturnType<typeof editor>>['account']) {
  return planTiers(await account.store.rows('plan_entries')).map(
    ([tier, list]) => [tier, list.map((e) => e.item_id)] as const,
  );
}

describe('entry ids', () => {
  it('match the shared NS_PLAN_ENTRY cases', () => {
    const data = JSON.parse(
      readFileSync(
        new URL('../../../tools/fixtures/uuid-namespaces.json', import.meta.url),
        'utf8',
      ),
    ) as { cases: { namespace: string; name: string; uuid: string }[] };
    const c = data.cases.find(
      (x) => x.namespace === 'NS_PLAN_ENTRY' && x.name.startsWith('item:'),
    )!;
    expect(planEntryId(c.name.slice('item:'.length))).toBe(c.uuid);
  });
});

describe('tiers', () => {
  it('creates an entry with its target, then appends to the tier', async () => {
    const { account, plan } = await editor();
    await plan.setTier(ids[0], 'A');
    await plan.setTier(ids[1], 'A');
    await plan.setTier(ids[2], 'S');
    const row = await account.store.row('plan_entries', planEntryId(ids[0]));
    expect(row).toMatchObject({ target_kind: 'item', item_id: ids[0], tier: 'A', set_by: 'user' });
    expect(row?.lot_id ?? null).toBeNull();
    expect(await order(account)).toEqual([
      ['S', [ids[2]]],
      ['A', [ids[0], ids[1]]],
      ['B', []],
      ['C', []],
    ]);
  });

  it('moves inside a tier and across tiers by index', async () => {
    const { account, plan } = await editor();
    for (const id of ids.slice(0, 3)) await plan.setTier(id, 'B');
    const shown = ids.slice(0, 3).map(planEntryId);
    await plan.setTier(ids[2], 'B', { index: 0, order: shown });
    expect((await order(account))[2]).toEqual(['B', [ids[2], ids[0], ids[1]]]);
    await plan.setTier(ids[1], 'S', { index: 0, order: [] });
    expect(await order(account)).toEqual([
      ['S', [ids[1]]],
      ['A', []],
      ['B', [ids[2], ids[0]]],
      ['C', []],
    ]);
    const keys = (await account.store.rows('plan_entries')).map((e) => String(e.sort_key));
    expect(keys.every((k) => /^[0-9A-Za-z]+$/.test(k))).toBe(true);
  });

  it('moves by the order shown, not by every live entry of the tier', async () => {
    const { account, plan } = await editor();
    // b sits first in tier B but is not shown (its item left the library); the user sees a, c, d.
    for (const id of [ids[1], ids[0], ids[2], ids[3]]) await plan.setTier(id, 'B');
    const shown = [ids[0], ids[2], ids[3]].map(planEntryId);
    await plan.setTier(ids[3], 'B', { index: 1, order: shown });
    const visible = (await order(account))[2][1].filter((x) => x !== ids[1]);
    expect(visible).toEqual([ids[0], ids[3], ids[2]]);
  });

  it('renumbers the tier when the neighbors’ keys tie', async () => {
    const { account, plan } = await editor();
    for (const id of ids.slice(0, 3)) await plan.setTier(id, 'A');
    // Two devices put a and b at the same key; c moves between them.
    for (const id of ids.slice(0, 2))
      await account.write('plan_entries', planEntryId(id), { sort_key: 'V' });
    const shown = ids.slice(0, 3).map(planEntryId);
    await plan.setTier(ids[2], 'A', { index: 1, order: shown });
    expect((await order(account))[1]).toEqual(['A', [ids[0], ids[2], ids[1]]]);
    const keys = (await account.store.rows('plan_entries')).map((e) => String(e.sort_key));
    expect(new Set(keys).size).toBe(3);
  });

  it('keeps a tier change on an item already in the tier where it is', async () => {
    const { account, plan } = await editor();
    await plan.setTier(ids[0], 'C');
    await plan.setTier(ids[1], 'C');
    const before = (await account.store.row('plan_entries', planEntryId(ids[0])))!.sort_key;
    await plan.setTier(ids[0], 'C');
    expect((await account.store.row('plan_entries', planEntryId(ids[0])))!.sort_key).toBe(before);
  });

  it('takes an item off the list; it can come back', async () => {
    const { account, plan } = await editor();
    await plan.setTier(ids[0], 'S');
    await plan.setTier(ids[0], null);
    expect((await account.store.row('plan_entries', planEntryId(ids[0])))!.tier).toBeNull();
    expect((await order(account))[0]).toEqual(['S', []]);
    await plan.setTier(ids[0], 'A');
    expect((await order(account))[1]).toEqual(['A', [ids[0]]]);
  });

  it('stores a max bid and its currency; null clears it', async () => {
    const { account, plan } = await editor();
    await plan.setTier(ids[0], 'S');
    await plan.setMaxBid(ids[0], 42.5, 'USD');
    expect(await account.store.row('plan_entries', planEntryId(ids[0]))).toMatchObject({
      max_bid: 42.5,
      currency: 'USD',
    });
    await plan.setMaxBid(ids[0], null, null);
    expect((await account.store.row('plan_entries', planEntryId(ids[0])))!.max_bid).toBeNull();
  });

  it('orders by sort key, then id, as the Mac does', () => {
    const rows = [
      { id: 'z', tier: 'A', sort_key: 'V', item_id: '1', deleted_at: null },
      { id: 'y', tier: 'A', sort_key: 'V', item_id: '2', deleted_at: null },
      { id: 'x', tier: 'A', sort_key: 'G', item_id: '3', deleted_at: null },
      { id: 'w', tier: 'A', sort_key: 'B', item_id: '4', deleted_at: '2026-01-01' },
    ];
    expect(planTiers(rows)[1][1].map((r) => r.id)).toEqual(['x', 'y', 'z']);
    expect(compareKeys('G', 'V')).toBe(-1);
  });
});
