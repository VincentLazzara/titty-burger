// The priority list (SHOP-12) on the web, ported from SaverCore `PlanModel.swift`: tiers S, A, B
// and C, each in sort-key order. An entry's id comes from its item (NS_PLAN_ENTRY in
// tools/fixtures/uuid-namespaces.json), so every device writes the same row. Taking an item off
// the list clears its tier; the entry stays, with its bids.
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import { uuidV5 } from '@saver/extension/sync/tags';
import { between, compareKeys, spread } from './sortKey';

export const NS_PLAN_ENTRY = 'c3a1f2e4-5b6d-4e7f-9a0b-1c2d3e4f5a6b';
export const TIERS = ['S', 'A', 'B', 'C'] as const;
export type Tier = (typeof TIERS)[number];

/** Past this length a tier's keys are renumbered (ADR-0013 §3). */
const MAX_KEY = 64;

export function planEntryId(itemId: string): string {
  return uuidV5(NS_PLAN_ENTRY, `item:${itemId.toLowerCase()}`);
}

function byKey(a: Row, b: Row): number {
  return compareKeys(String(a.sort_key ?? ''), String(b.sort_key ?? '')) || compareKeys(a.id, b.id);
}

/** Live entries by tier, in display order; entries without a tier are left out. */
export function planTiers(entries: Row[]): [Tier, Row[]][] {
  const live = entries.filter((e) => e.deleted_at == null);
  return TIERS.map((tier) => [tier, live.filter((e) => e.tier === tier).sort(byKey)]);
}

export class PlanEditor {
  constructor(readonly account: Account) {}

  /**
   * Puts the item in `tier`; null takes it off the list. Without `move` it goes to the end of the
   * tier, and asking for the tier it is already in leaves it where it is. With `move` it goes to
   * `index` of `order`, the tier's entry ids as the user sees them (as SaverCore `setPlanTier`):
   * the key comes from its neighbors on screen, not from entries the screen leaves out. When
   * those neighbors' keys tie (two devices wrote the same key) or grow too long, the shown
   * entries are renumbered with `spread()`.
   */
  setTier(
    itemId: string,
    tier: Tier | null,
    move?: { index: number; order: readonly string[] },
  ): Promise<void> {
    const store = this.account.store;
    return store.transaction(async () => {
      const id = planEntryId(itemId);
      const current = await store.row('plan_entries', id);
      const fields: Record<string, unknown> = { set_by: 'user' };
      if (!current || current.target_kind == null) {
        fields.target_kind = 'item';
        fields.item_id = itemId;
      }
      if (tier === null) {
        fields.tier = null;
        await this.account.write('plan_entries', id, fields);
        return;
      }
      if (!move && current?.tier === tier && current.deleted_at == null) return;
      const live = (await store.rows('plan_entries')).filter(
        (e) => e.deleted_at == null && e.tier === tier && e.id !== id,
      );
      const byId = new Map(live.map((e) => [e.id, e]));
      // The neighbors: the shown entries of the tier, else (no move) every live one.
      const others = move
        ? move.order.filter((x) => x !== id && byId.has(x)).map((x) => byId.get(x)!)
        : live.sort(byKey);
      const at = Math.max(0, Math.min(move?.index ?? others.length, others.length));
      const keyOf = (e: Row | undefined) => (e ? String(e.sort_key ?? '') || null : null);
      const lower = at > 0 ? keyOf(others[at - 1]) : null;
      const upper = at < others.length ? keyOf(others[at]) : null;
      fields.tier = tier;
      const key =
        lower !== null && upper !== null && compareKeys(lower, upper) >= 0
          ? null
          : between(lower, upper);
      if (key !== null && key.length <= MAX_KEY) {
        fields.sort_key = key;
        await this.account.write('plan_entries', id, fields);
        return;
      }
      const ordered = [
        ...others.slice(0, at).map((e) => e.id),
        id,
        ...others.slice(at).map((e) => e.id),
      ];
      const keys = spread(ordered.length);
      for (const [n, entry] of ordered.entries()) {
        if (entry === id)
          await this.account.write('plan_entries', id, { ...fields, sort_key: keys[n] });
        else if (keyOf(byId.get(entry)) !== keys[n])
          await this.account.write('plan_entries', entry, { sort_key: keys[n] });
      }
    });
  }

  /** The most the user will bid; null clears it. */
  setMaxBid(itemId: string, amount: number | null, currency: string | null): Promise<void> {
    const store = this.account.store;
    return store.transaction(async () => {
      const id = planEntryId(itemId);
      const fields: Record<string, unknown> = { max_bid: amount, currency, set_by: 'user' };
      if ((await store.row('plan_entries', id))?.target_kind == null) {
        fields.target_kind = 'item';
        fields.item_id = itemId;
      }
      await this.account.write('plan_entries', id, fields);
    });
  }
}
