// The saved auction lots as Auctions, its badge and the alerts read them (WP-10.26): each lot's
// effective end time and how fresh it is, from the values its card shows (`listingValues`: the
// user's override over the observed value, as the reminders' rule on the server). The web reads
// no auction site, so these are the last values a device saw.
import type { Row } from '@saver/extension/sync/merge';
import type { Library } from '@/data/library';
import { listingValues, type ListingValues } from '@/ui/library/listing';
import { URGENCY_MS } from '@/core/urgency';

export interface Lot {
  item: Row;
  values: ListingValues | null;
  /** The effective end time, or null when no device read one. */
  endsAt: number | null;
  /** When the values were read. */
  asOf: number | null;
  /** Closed, or past its end time. */
  over: boolean;
}

type LotSource = Pick<Library, 'auctions' | 'products'>;

export function lotOf(item: Row, library: LotSource, now: number): Lot {
  const values = listingValues(item, library.products.get(item.id), library.auctions.get(item.id));
  const endsAt = values?.endsAt ?? null;
  return {
    item,
    values,
    endsAt,
    asOf: values?.asOf ?? null,
    over: values?.status === 'closed' || (endsAt !== null && endsAt <= now),
  };
}

/** A saved lot the library shows: an auction item, live, not archived. */
export function isSavedLot(item: Row): boolean {
  return (
    item.type === 'auction' && item.deleted_at == null && item.purged_at == null && !item.archived
  );
}

export function savedLots(items: readonly Row[], library: LotSource, now: number): Lot[] {
  return items.filter(isSavedLot).map((item) => lotOf(item, library, now));
}

/** Open lots that end within 24 hours (R-37): what the sidebar badge counts. */
export function endingSoon(lots: readonly Lot[], now: number): Lot[] {
  return lots.filter(
    (l) => !l.over && l.endsAt !== null && l.endsAt - now <= URGENCY_MS.day && l.endsAt > now,
  );
}

/** Open lots first, soonest end first (no end time last); then ended lots, latest first. */
export function byEnd(a: Lot, b: Lot): number {
  if (a.over !== b.over) return a.over ? 1 : -1;
  const x = a.endsAt ?? Infinity;
  const y = b.endsAt ?? Infinity;
  if (x === y) return String(a.item.id).localeCompare(String(b.item.id));
  return a.over ? y - x : x - y;
}
