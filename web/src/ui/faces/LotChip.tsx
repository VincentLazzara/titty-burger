// A lot's countdown and house on a card (07 §4.5, R-36, audit #12): the countdown chip is the
// auctions view's `Countdown` (C14, WP-10.26), in the urgency color, ticking each second in the
// last ten minutes; the house is a muted name with its colored dot.
import type { Row } from '@saver/extension/sync/merge';
import { countdown, isStale, urgency } from '@/core/urgency';
import { cn } from '@/lib/cn';
import { useApp } from '@/ui/app/context';
import { Countdown } from '@/ui/auctions/Countdown';
import { useCountdownNow } from '@/ui/auctions/useTick';
import { houseOf } from '@/ui/library/house';
import { listingValues } from '@/ui/library/listing';

/** A lot's values, its urgency now and its countdown's words. */
export function useLot(item: Row) {
  const { library } = useApp();
  const auction = library.auctions.get(item.id);
  const v = listingValues(item, undefined, auction);
  // A lot the house has closed has ended, whatever its end time says.
  const closed = v?.status === 'closed' || v?.status === 'ended';
  const endsAt = closed ? Math.min(v?.endsAt ?? 1, 1) : (v?.endsAt ?? null);
  const now = useCountdownNow(endsAt);
  const level = urgency(endsAt, now);
  return {
    auction,
    values: v,
    endsAt,
    level,
    text: countdown(endsAt, now),
    /** The end time was read over an hour ago: never shown as fresh (R-36). */
    old: level !== 'ended' && level !== 'unknown' && isStale(v?.asOf ?? null, now),
  };
}

/** The countdown chip, in its urgency color. */
export function LotChip({ item, className }: { item: Row; className?: string }) {
  const lot = useLot(item);
  return (
    <Countdown
      endsAt={lot.endsAt}
      asOf={lot.values?.asOf ?? null}
      size="sm"
      className={cn('shrink-0', className)}
    />
  );
}

/** A lot's house as a muted name with its colored dot (audit #12). */
export function HouseDot({ item, className }: { item: Row; className?: string }) {
  const { library } = useApp();
  const house = houseOf(item, library.auctions.get(item.id));
  if (!house) return null;
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', className)}>
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: house.color }}
      />
      <span className="truncate">{house.name}</span>
    </span>
  );
}
