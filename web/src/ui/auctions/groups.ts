// Auctions' one order (WP-10.37, feedback B1: "make it priority by default that should not
// change"): the tiers S, A, B and C, each in the user's order with the saved lots and catalog
// lots it ranks; then the open lots not ranked, those ending within a day first, each by end time;
// then the ended lots not ranked. A ranked lot keeps its tier when it ends.
import type { Row } from '@saver/extension/sync/merge';
import { planTiers, type Tier } from '@/core/plan';
import { URGENCY_MS } from '@/core/urgency';
import { byEnd, type Lot } from './lots';

export interface AuctionGroups {
  /** The tiers with entries to show, in order. */
  tiers: [Tier, Row[]][];
  soon: Lot[];
  later: Lot[];
  ended: Lot[];
  /** Some tier has an entry. */
  ranked: boolean;
}

export function auctionGroups(
  lots: readonly Lot[],
  entries: Row[],
  catalogLots: ReadonlySet<string>,
  now: number,
): AuctionGroups {
  const byItem = new Map(lots.map((l) => [l.item.id, l]));
  const tiers = planTiers(entries)
    .map(
      ([tier, list]) =>
        [
          tier,
          list.filter((e) =>
            e.target_kind === 'item'
              ? byItem.has(e.item_id as string)
              : catalogLots.has(e.lot_id as string),
          ),
        ] as [Tier, Row[]],
    )
    .filter(([, list]) => list.length > 0);
  const ranked = new Set(tiers.flatMap(([, list]) => list.map((e) => e.item_id as string)));
  const rest = lots.filter((l) => !ranked.has(l.item.id)).sort(byEnd);
  const open = rest.filter((l) => !l.over);
  const soon = open.filter((l) => l.endsAt !== null && l.endsAt - now <= URGENCY_MS.day);
  return {
    tiers,
    soon,
    later: open.filter((l) => !soon.includes(l)),
    ended: rest.filter((l) => l.over),
    ranked: tiers.length > 0,
  };
}
